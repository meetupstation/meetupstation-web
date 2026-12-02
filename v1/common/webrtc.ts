import * as signalling from './signalling.js';


export class EchoStream {
    remoteStreamId: string = '';
    remotePeerConnection: RTCPeerConnection|null = null;
    remoteTracks: (MediaStreamTrack|null)[] = [null, null];
}

export class Streamer {
    echoStreams: EchoStream[]; // size: echo streams

    constructor(echoStreamCount: number) {
        this.echoStreams = Array.from(
            {length: echoStreamCount},
            () => new EchoStream()
        );
    }

    find(streamId: string): number {
        let index = 0;
        for (; index != this.echoStreams.length; ++index) {
            if (this.echoStreams[index].remoteStreamId === streamId) {
                break;
            }
        }
        return index;
    }

    bind(remoteTrack: MediaStreamTrack,
        remoteStream: MediaStream,
        remotePeerConnection: RTCPeerConnection): number {
        const streamId = remoteStream.id;

        let echoStreamIndex = this.find(streamId);
        if (echoStreamIndex === this.echoStreams.length) {
            echoStreamIndex = (function(streamId: string, echoStreams: EchoStream[]) {
                let index = 0;
                for (; index != echoStreams.length; ++index) {
                    if (echoStreams[index].remoteStreamId === '') {
                        echoStreams[index].remoteStreamId = streamId;
                        break;
                    }
                }
                return index;
            })(streamId, this.echoStreams);
        }
        if (echoStreamIndex === this.echoStreams.length) {
            throw new Error('all echo tracks are busy');
        }
        const trackIndexMap: Record<string, number> = {
            video: 0,
            audio: 1
        };
        const trackIndex = trackIndexMap[remoteTrack.kind];

        this.echoStreams[echoStreamIndex].remoteTracks[trackIndex] = remoteTrack;
        this.echoStreams[echoStreamIndex].remotePeerConnection = remotePeerConnection;

        return echoStreamIndex;
    }

    unbind(remoteTrack: MediaStreamTrack | null,
        remotePeerConnection: RTCPeerConnection) {

        if (remoteTrack === null) {
            return;
        }

        const trackIndexMap: Record<string, number> = {
            video: 0,
            audio: 1
        };
        const trackIndex = trackIndexMap[remoteTrack.kind];

        const echoStreamIndex = (function(echoStreams: EchoStream[], remoteTrack: MediaStreamTrack, remotePeerConnection: RTCPeerConnection) {
            let index = 0;
            for (; index != echoStreams.length; ++index) {
                if (echoStreams[index].remotePeerConnection === remotePeerConnection &&
                    echoStreams[index].remoteTracks.some(function (item) {
                        return item === remoteTrack;
                    })) {
                    break;
                }
            }
            return index;
        })(this.echoStreams, remoteTrack, remotePeerConnection);

        if (echoStreamIndex === this.echoStreams.length) {
            return;
        }

        this.echoStreams[echoStreamIndex].remoteTracks[trackIndex] = null;
        let allClosed = true;
        for (let trackIndex = 0; trackIndex != this.echoStreams[echoStreamIndex].remoteTracks.length; ++trackIndex) {
            if (this.echoStreams[echoStreamIndex].remoteTracks[trackIndex] !== null) {
                allClosed = false;
                break;
            }
        }

        if (allClosed) {
            this.echoStreams[echoStreamIndex].remotePeerConnection = null;
            this.echoStreams[echoStreamIndex].remoteStreamId = '';
        }
    }

    onClosePeer(peerConnection: RTCPeerConnection) {
        const transceivers = peerConnection.getTransceivers();
        for (let index = 0; index != transceivers.length; ++index) {
            const transceiver = transceivers[index];
            this.unbind(transceiver.sender.track, peerConnection);
        }
    }
}

export class Peer {
    peerConnection: RTCPeerConnection;
    connectionId: number;

    constructor(connectionId: number,
        peerConnection: RTCPeerConnection
    ) {
        this.connectionId = connectionId;
        this.peerConnection = peerConnection;
    }
}

export class Room {
    id: number;
    interruptMeet: boolean = false;
    signalling: signalling.SignallingScope;
    meetingType: signalling.MeetingType|null = null;
    peers: Map<number, Peer> = new Map();
    _peerConnectionId: number = 1;

    cameraDeviceId: string = '';
    placeholderVideoTrack: MediaStreamTrack | null = null;
    cameraTrack: MediaStreamTrack | null = null;
    micTrack: MediaStreamTrack | null = null;

    ownStreamCount: number = 1;
    streamer: Streamer;

    key: CryptoKey | null = null;

    constructor(id: number,
        hostId: string,
        server: string,
        echoStreamCount: number,
        key: CryptoKey | null) {
        this.id = id;
        this.signalling = new signalling.SignallingScope(hostId, server, this.ownStreamCount, key);
        this.streamer = new Streamer(echoStreamCount);
        this.key = key;
    }

    getPeer(peerConnectionId: number) : Peer {
        return this.peers.get(peerConnectionId)!;
    }

    getAndUpdatePeerConnectionId() : number {
        const peerConnectionId = this._peerConnectionId;

        do {
            ++this._peerConnectionId;
            if (this._peerConnectionId == 999999) {
                this._peerConnectionId = 0;
            }
        } while (this._peerConnectionId == 0);

        return peerConnectionId;
    }

    async initializePeerConnection(
        peerConnectionId: number,
        rtcConfiguration: RTCConfiguration
    ): Promise<void> {
        const peerConnection = new RTCPeerConnection(rtcConfiguration);

        this.peers.set(peerConnectionId, new Peer(peerConnectionId, peerConnection));
    }

    async setupTracksAndDataHandlers(peerConnection: RTCPeerConnection): Promise<void> {
        // const capabilitiesVideo = [{
        //     mimeType: 'video/H264',
        //     clockRate: 90000,
        //     sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e032'
        // }];
        // const capabilitiesAudio =
        // [{
        //     mimeType: 'audio/opus',
        //     clockRate: 48000,
        //     channels: 2,
        //     sdpFmtpLine: 'minptime=10;useinbandfec=1' }
        // ];

        const worker = !this.key ?
            null :
            new Worker(new URL('./e2ee.js', import.meta.url), { type: 'module' });

        // const capabilitiesVideo = RTCRtpReceiver.getCapabilities('video')!.codecs.filter(function (codec) {
        //     return codec.mimeType === 'video/H264' &&
        //             codec.clockRate === 90000;// &&
        //     //codec.sdpFmtpLine?.includes('packetization-mode=1');
        //     //codec.sdpFmtpLine?.includes('profile-level-id=42e0');
        // });
        // if (!capabilitiesVideo.length) {
        //     throw new Error('cannot specify the required video codec');
        // }
        const capabilitiesVideo = [{
            mimeType: 'video/H264',
            clockRate: 90000,
            sdpFmtpLine: 'packetization-mode=1'
        }];

        // const capabilitiesAudio = RTCRtpReceiver.getCapabilities('audio')!.codecs.filter(function (codec) {
        //     return codec.mimeType === 'audio/opus' &&
        //             codec.channels === 2 &&
        //             codec.clockRate === 48000;// &&
        //     // codec.sdpFmtpLine?.includes('minptime=10') &&
        //     // codec.sdpFmtpLine?.includes('useinbandfec=1');
        // });
        // if (!capabilitiesAudio.length) {
        //     throw new Error('cannot specify the required audio codec');
        // }
        const capabilitiesAudio =
        [{
            mimeType: 'audio/opus',
            clockRate: 48000,
            channels: 2
        }];

        for (let echoStreamIndex = 0; echoStreamIndex != this.streamer.echoStreams.length; ++echoStreamIndex) {
            const echoStream = this.streamer.echoStreams[echoStreamIndex];
            const localStream = new MediaStream();
            const vt = peerConnection.addTransceiver(echoStream.remoteTracks[0] ?? 'video',
                {
                    direction:'sendrecv',
                    streams: [localStream]
                });
            vt.setCodecPreferences(capabilitiesVideo);
            const at = peerConnection.addTransceiver(echoStream.remoteTracks[1] ?? 'audio',
                {
                    direction: 'sendrecv',
                    streams: [localStream]
                });
            at.setCodecPreferences(capabilitiesAudio);

            if (this.key) {
                at.sender.transform = new RTCRtpScriptTransform(worker!,
                    {
                        operation: 'encrypt',
                        key: this.key
                    });
                at.receiver.transform = new RTCRtpScriptTransform(worker!,
                    {
                        operation: 'decrypt',
                        key: this.key
                    });
                vt.sender.transform = new RTCRtpScriptTransform(worker!,
                    {
                        operation: 'encrypt',
                        key: this.key
                    });
                vt.receiver.transform = new RTCRtpScriptTransform(worker!,
                    {
                        operation: 'decrypt',
                        key: this.key
                    });
            }
        }
        for (let index = 0; index != this.ownStreamCount; ++index) {
            const localStream = new MediaStream();
            const vt = peerConnection.addTransceiver('video',
                {
                    direction:'sendrecv',
                    streams: [localStream]
                });

            vt.setCodecPreferences(capabilitiesVideo);
            const at = peerConnection.addTransceiver('audio',
                {
                    direction: 'sendrecv',
                    streams: [localStream]
                });

            at.setCodecPreferences(capabilitiesAudio);
            if (this.key) {
                at.sender.transform = new RTCRtpScriptTransform(worker!,
                    {
                        operation: 'encrypt',
                        key: this.key
                    });
                at.receiver.transform = new RTCRtpScriptTransform(worker!,
                    {
                        operation: 'decrypt',
                        key: this.key
                    });
                vt.sender.transform = new RTCRtpScriptTransform(worker!,
                    {
                        operation: 'encrypt',
                        key: this.key
                    });
                vt.receiver.transform = new RTCRtpScriptTransform(worker!,
                    {
                        operation: 'decrypt',
                        key: this.key
                    });
            }
        }
    }

    async setEchoTrack(remoteTrack: MediaStreamTrack,
        echoStreamIndex: number,
        peerConnection: RTCPeerConnection): Promise<void> {

        if (this.meetingType === signalling.MeetingType.GUEST) {
            return;
        }

        const trackIndexMap: Record<string, number> = {
            video: 0,
            audio: 1
        };
        const trackIndex = trackIndexMap[remoteTrack.kind];

        for (const [_, peer] of this.peers) {
            const transceivers = peer.peerConnection.getTransceivers();
            try {
                if (peerConnection !== peer.peerConnection) {
                    await transceivers[2 * echoStreamIndex + trackIndex].sender.replaceTrack(remoteTrack);
                } else {
                    await transceivers[2 * echoStreamIndex + trackIndex].sender.replaceTrack(null);
                }
            } catch (_) {}
        }
    }

    // async resetEchoTrack(echoStreamIndex: number): Promise<void> {
    //     if (this.meetingType === signalling.MeetingType.GUEST) {
    //         return;
    //     }

    //     for (const [_, peer] of this.peers) {
    //         const transceivers = peer.peerConnection.getTransceivers();
    //         try {
    //                 await transceivers[2 * echoStreamIndex + 0].sender.replaceTrack(null);
    //                 await transceivers[2 * echoStreamIndex + 1].sender.replaceTrack(null);
    //         } catch (_) {}
    //     }
    // }

    async setPlaceholderVideoTrack(placeholderVideoTrack: MediaStreamTrack | null): Promise<void> {
        this.placeholderVideoTrack = placeholderVideoTrack;
        for (const [_, peer] of this.peers) {
            let skipEchoStreamCount = this.meetingType === signalling.MeetingType.GUEST ?
                0 :
                this.streamer.echoStreams.length;

            const transceivers = peer.peerConnection.getTransceivers();
            for (const transceiver of transceivers) {
                if (transceiver.receiver.track.kind === 'video') {
                    if (skipEchoStreamCount > 0) {
                        --skipEchoStreamCount;
                        continue;
                    }
                    if (transceiver.sender.track === this.placeholderVideoTrack) {
                        continue;
                    }
                    try {
                        await transceiver.sender.replaceTrack(this.placeholderVideoTrack);
                    } catch (_) {}
                }
            }
        }
    }

    async setCameraTrack(cameraTrack: MediaStreamTrack | null): Promise<void> {
        this.cameraTrack = cameraTrack;
        for (const [_, peer] of this.peers) {
            let skipEchoStreamCount = this.meetingType === signalling.MeetingType.GUEST ?
                0 :
                this.streamer.echoStreams.length;

            const transceivers = peer.peerConnection.getTransceivers();
            for (const transceiver of transceivers) {
                if (transceiver.receiver.track.kind === 'video') {
                    if (skipEchoStreamCount > 0) {
                        --skipEchoStreamCount;
                        continue;
                    }
                    if (transceiver.sender.track === this.cameraTrack) {
                        continue;
                    }
                    try {
                        await transceiver.sender.replaceTrack(this.cameraTrack);
                    } catch (_) {}
                }
            }
        }
    }

    async setMicTrack(micTrack: MediaStreamTrack | null): Promise<void> {
        this.micTrack = micTrack;
        for (const [_, peer] of this.peers) {
            let skipEchoStreamCount = this.meetingType === signalling.MeetingType.GUEST ?
                0 :
                this.streamer.echoStreams.length;

            const transceivers = peer.peerConnection.getTransceivers();
            for (const transceiver of transceivers) {
                if (transceiver.receiver.track.kind === 'audio') {
                    if (skipEchoStreamCount > 0) {
                        --skipEchoStreamCount;
                        continue;
                    }
                    if (transceiver.sender.track === this.micTrack) {
                        continue;
                    }
                    try {
                        await transceiver.sender.replaceTrack(this.micTrack);
                    } catch (_) {}
                }
            }
        }
    }

    async ifHostPrepareOffer(peerConnection: RTCPeerConnection): Promise<void> {
        this.meetingType = await (
            async (meetingTypeInsist: signalling.MeetingType|null)
                : Promise<signalling.MeetingType> => {
                if (!this.signalling.id) {
                    return signalling.MeetingType.HOST;
                }

                if (meetingTypeInsist === null) {
                    try {
                        await this.signalling.hostGet();
                        return signalling.MeetingType.GUEST;
                    } catch (error) {
                        if (this.signalling.complete) {
                            this.signalling.complete = false;
                            return signalling.MeetingType.HOST;
                        } else {
                            throw error;
                        }
                    }
                } else {
                    return meetingTypeInsist;
                }
            })(this.meetingType);

        if (this.meetingType === signalling.MeetingType.HOST) {
            await this.setupTracksAndDataHandlers(peerConnection);
            await this.signalling.hostPost();

            const offer = await peerConnection.createOffer();

            await peerConnection.setLocalDescription(offer);
            this.signalling.localSessionDescription =
                btoa(JSON.stringify(peerConnection.localDescription));
        } else /*if (room.meetingType === webrtcElements.MeetingType.GUEST) */{
        }
    }

    async waitForIceConnected(peerConnection: RTCPeerConnection): Promise<boolean> {
        const stepWait = 200;

        const startTime = Date.now();
        const timeout = (() => {
            if (this.meetingType === signalling.MeetingType.HOST) {
                return 11_000;
            } else {
                return 9_000;
            }
        })();

        while ([
            'new',
            'checking'
        ].indexOf(peerConnection.iceConnectionState) !== -1 &&
        this.interruptMeet === false &&
        Date.now() - startTime < timeout) {
            await this.signalling.polling(peerConnection, this.meetingType!);

            await new Promise(resolve => setTimeout(resolve, stepWait));
        }

        if ([
            'new',
            'checking'
        ].indexOf(peerConnection.iceConnectionState) !== -1) {
            return false;
        } else if ([
            'connected',
            'completed'
        ].indexOf(peerConnection.iceConnectionState) === -1) {
            throw new Error(`iceConnectionState: ${peerConnection.iceConnectionState} when expecting 'connected'`);
        }

        return true;
    }

    async waitForIceClosed(peerConnection: RTCPeerConnection): Promise<void> {
        const stepWait = 200;

        while ([
            'connected',
            'completed',
            'disconnected'
        ].indexOf(peerConnection.iceConnectionState) !== -1 &&
            this.interruptMeet === false) {
            await this.signalling.polling(peerConnection, this.meetingType!);

            await new Promise(resolve => setTimeout(resolve, stepWait));
        }

        if ([
            'connected',
            'completed',
            'disconnected'
        ].indexOf(peerConnection.iceConnectionState) !== -1) {
            return;
        } else if ([
            'failed',
            'closed'
        ].indexOf(peerConnection.iceConnectionState) === -1) {
            throw new Error(`iceConnectionState: ${peerConnection.iceConnectionState} when expecting 'closed'`);
        }
    }
}

export function createPlaceholderVideoTrack(): MediaStreamTrack {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;

    const context = canvas.getContext('2d')!;

    const icon = new Image();
    icon.src = '/icons/audio-lines.svg';

    const draw = () => {
        context.fillStyle = '#f3f3f3';
        context.fillRect(0, 0, canvas.width, canvas.height);

        if (icon.complete && icon.naturalWidth > 0) {
            const size = 96;
            context.drawImage(
                icon,
                (canvas.width - size) / 2,
                (canvas.height - size) / 2,
                size,
                size
            );
        }
    };

    icon.onload = draw;

    draw();

    const track = canvas.captureStream().getVideoTracks()[0];
    const timer = setInterval(draw, 500);

    track.addEventListener('ended', () => {
        clearInterval(timer);
        canvas.remove();
    });

    return track;
}
