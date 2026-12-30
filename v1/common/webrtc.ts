import * as signalling from './signalling.js';
import * as storage from '../storage.js';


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
    workers: Worker[] = [];
    dataChannel: RTCDataChannel | null = null;

    constructor(connectionId: number,
        peerConnection: RTCPeerConnection
    ) {
        this.connectionId = connectionId;
        this.peerConnection = peerConnection;
    }

    attachE2EE(endpoint: RTCRtpSender | RTCRtpReceiver,
        operation: 'encrypt' | 'decrypt',
        key: CryptoKey) {
        const worker = new Worker(new URL('./e2ee.js', import.meta.url), { type: 'module' });
        this.workers.push(worker);

        endpoint.transform = new RTCRtpScriptTransform(worker, {
            operation: operation,
            key: key
        });
    }

    onClose() {
        for (const worker of this.workers) {
            worker.terminate();
        }
    }

    prepareDataChannel() {
        this.dataChannel = this.peerConnection.createDataChannel('meetupstation', {
            ordered: true,
            negotiated: true,
            id: 0
        });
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
        this.signalling = new signalling.SignallingScope(hostId, server, this.ownStreamCount);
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

    async setupTracksAndDataHandlers(peer: Peer): Promise<void> {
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
        // codec capabilities setting in guest transceiver set up part
        // 1. when trying to set fixed capability, the browser complains
        //      for non exact config.
        // 2. when filtering fron existing capabilities, the peer errors
        //      unable to parse ...


        const capabilitiesVideo = RTCRtpReceiver.getCapabilities('video')!.codecs.filter(function (codec) {
            return codec.mimeType === 'video/H264' &&
                    codec.clockRate === 90000 &&
                    codec.sdpFmtpLine?.includes('packetization-mode=1');
            //codec.sdpFmtpLine?.includes('profile-level-id=42e0');
        });
        if (!capabilitiesVideo.length) {
            throw new Error('cannot specify the required video codec');
        }

        const capabilitiesAudio = RTCRtpReceiver.getCapabilities('audio')!.codecs.filter(function (codec) {
            return codec.mimeType === 'audio/opus' &&
                    codec.channels === 2 &&
                    codec.clockRate === 48000;// &&
            // codec.sdpFmtpLine?.includes('minptime=10') &&
            // codec.sdpFmtpLine?.includes('useinbandfec=1');
        });
        if (!capabilitiesAudio.length) {
            throw new Error('cannot specify the required audio codec');
        }

        for (let echoStreamIndex = 0; echoStreamIndex != this.streamer.echoStreams.length; ++echoStreamIndex) {
            const echoStream = this.streamer.echoStreams[echoStreamIndex];
            const localStream = new MediaStream();
            const vt = peer.peerConnection.addTransceiver(echoStream.remoteTracks[0] ?? 'video',
                {
                    direction:'sendrecv',
                    streams: [localStream]
                });
            const at = peer.peerConnection.addTransceiver(echoStream.remoteTracks[1] ?? 'audio',
                {
                    direction: 'sendrecv',
                    streams: [localStream]
                });

            vt.setCodecPreferences(capabilitiesVideo);
            at.setCodecPreferences(capabilitiesAudio);

            if (this.key) {
                peer.attachE2EE(at.sender, 'encrypt', this.key);
                peer.attachE2EE(at.receiver, 'decrypt', this.key);
                peer.attachE2EE(vt.sender, 'encrypt', this.key);
                peer.attachE2EE(vt.receiver, 'decrypt', this.key);
            }
        }
        for (let index = 0; index != this.ownStreamCount; ++index) {
            const localStream = new MediaStream();
            const vt = peer.peerConnection.addTransceiver('video',
                {
                    direction:'sendrecv',
                    streams: [localStream]
                });

            const at = peer.peerConnection.addTransceiver('audio',
                {
                    direction: 'sendrecv',
                    streams: [localStream]
                });

            vt.setCodecPreferences(capabilitiesVideo);
            at.setCodecPreferences(capabilitiesAudio);

            if (this.key) {
                peer.attachE2EE(at.sender, 'encrypt', this.key);
                peer.attachE2EE(at.receiver, 'decrypt', this.key);
                peer.attachE2EE(vt.sender, 'encrypt', this.key);
                peer.attachE2EE(vt.receiver, 'decrypt', this.key);
            }
        }

        peer.prepareDataChannel();
    }

    async encryptMessage(plainMessage: string): Promise<string> {
        if (this.key === null) {
            return plainMessage;
        }
        const encoder = new TextEncoder();

        const iv = crypto.getRandomValues(new Uint8Array(12));

        const encrypted = await crypto.subtle.encrypt(
            {
                name: 'AES-GCM',
                iv: iv
            },
            this.key,
            encoder.encode(plainMessage)
        );

        const combined = new Uint8Array(
            iv.length + encrypted.byteLength
        );

        combined.set(iv);
        combined.set(new Uint8Array(encrypted), iv.length);

        return storage.encodeBase64Url(combined);
    }

    async decryptMessage(encryptedMessage: string): Promise<string> {
        if (this.key === null) {
            return encryptedMessage;
        }
        const combined = storage.decodeBase64Url(encryptedMessage);

        const iv = combined.slice(0, 12);
        const encrypted = combined.slice(12);

        const decrypted = await crypto.subtle.decrypt(
            {
                name: 'AES-GCM',
                iv: iv
            },
            this.key,
            encrypted
        );

        return new TextDecoder().decode(decrypted);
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

    async ifHostPrepareOffer(peer: Peer): Promise<void> {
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
            await this.setupTracksAndDataHandlers(peer);
            await this.signalling.hostPost();

            const offer = await peer.peerConnection.createOffer();

            await peer.peerConnection.setLocalDescription(offer);
            this.signalling.localSessionDescription =
                btoa(JSON.stringify(peer.peerConnection.localDescription));
            // console.log(peer.peerConnection.localDescription!.sdp);
        } else /*if (room.meetingType === webrtcElements.MeetingType.GUEST) */{
        }
    }

    async waitForIceConnected(peer: Peer): Promise<boolean> {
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
        ].indexOf(peer.peerConnection.iceConnectionState) !== -1 &&
        this.interruptMeet === false &&
        Date.now() - startTime < timeout) {
            await this.polling(peer, this.meetingType!);

            await new Promise(resolve => setTimeout(resolve, stepWait));
        }

        if ([
            'new',
            'checking'
        ].indexOf(peer.peerConnection.iceConnectionState) !== -1) {
            return false;
        } else if ([
            'connected',
            'completed'
        ].indexOf(peer.peerConnection.iceConnectionState) === -1) {
            throw new Error(`iceConnectionState: ${peer.peerConnection.iceConnectionState} when expecting 'connected'`);
        }

        return true;
    }

    async waitForIceClosed(peer: Peer): Promise<void> {
        const stepWait = 200;

        while ([
            'connected',
            'completed',
            'disconnected'
        ].indexOf(peer.peerConnection.iceConnectionState) !== -1 &&
            this.interruptMeet === false) {
            await this.polling(peer, this.meetingType!);

            await new Promise(resolve => setTimeout(resolve, stepWait));
        }

        if ([
            'connected',
            'completed',
            'disconnected'
        ].indexOf(peer.peerConnection.iceConnectionState) !== -1) {
            return;
        } else if ([
            'failed',
            'closed'
        ].indexOf(peer.peerConnection.iceConnectionState) === -1) {
            throw new Error(`iceConnectionState: ${peer.peerConnection.iceConnectionState} when expecting 'closed'`);
        }
    }

    async polling(peer: Peer,
        meetingType: signalling.MeetingType) {

        if (this.signalling.complete) {
            return;
        }

        if (meetingType === signalling.MeetingType.HOST) {
            return await this.hostPolling(peer);
        } else {
            return await this.guestPolling(peer);
        }
    }

    async guestPolling(peer: Peer): Promise<void> {
        if (this.signalling.complete) {
            return;
        }

        try {
            await this.signalling.hostGet();
        } catch (error) {
            if (this.signalling.complete) {
                if (!this.signalling.accessKey) {
                    this.signalling.complete = false;
                }
                return;
            } else {
                throw error;
            }
        }

        if (this.signalling.remoteSessionDescription) {
            const remoteSessionDescription = this.signalling.remoteSessionDescription;
            this.signalling.remoteSessionDescription = '';

            if (!peer.peerConnection.remoteDescription) {
                const offerDescription = JSON.parse(atob(remoteSessionDescription));

                await peer.peerConnection.setRemoteDescription({
                    type: offerDescription.type,
                    sdp: sanitizeSdp(offerDescription.sdp)
                });

                const localStreams = Array.from(
                    {length: this.signalling.streamCount},
                    () => new MediaStream()
                );
                const mapKindCounter: Record<string, number> = {
                    video: 0,
                    audio: 0
                };

                for (const transceiver of peer.peerConnection.getTransceivers()) {
                    const localStreamIndex = mapKindCounter[transceiver.receiver.track.kind];
                    if (this.key) {
                        peer.attachE2EE(transceiver.receiver, 'decrypt', this.key);
                    }

                    if (localStreamIndex === localStreams.length) {
                        continue;
                    }
                    transceiver.direction = 'sendrecv';

                    transceiver.sender.setStreams(localStreams[localStreamIndex]);

                    if (this.key) {
                        peer.attachE2EE(transceiver.sender, 'encrypt', this.key);
                    }

                    mapKindCounter[transceiver.receiver.track.kind]++;
                }

                peer.prepareDataChannel();

                const answerDescription = await peer.peerConnection.createAnswer();
                await peer.peerConnection.setLocalDescription(answerDescription);

                this.signalling.localSessionDescription = btoa(JSON.stringify(peer.peerConnection.localDescription));
            }
        }

        if (this.signalling.remoteCandidates.length) {

            if (peer.peerConnection.remoteDescription) {
                const remoteCandidates = this.signalling.remoteCandidates;
                this.signalling.remoteCandidates = [];

                for (const candidate of remoteCandidates) {
                    await peer.peerConnection.addIceCandidate(JSON.parse(atob(candidate)));
                }
            }
        }

        if (this.signalling.localSessionDescription || this.signalling.localCandidates.length) {
            await this.signalling.guestPost();
        }
    }

    async hostPolling(peer: Peer): Promise<void> {
        if (this.signalling.complete) {
            // does not seem to happen
            // just does not poll after connected
            return;
        }

        if (this.signalling.localSessionDescription || this.signalling.localCandidates.length) {
            await this.signalling.hostPost();
        }

        await this.signalling.guestGet();

        if (this.signalling.remoteSessionDescription) {
            const remoteSessionDescription = this.signalling.remoteSessionDescription;
            this.signalling.remoteSessionDescription = '';

            if (!peer.peerConnection.remoteDescription) {
                const answerDescription = JSON.parse(atob(remoteSessionDescription));
                await peer.peerConnection.setRemoteDescription({
                    type: answerDescription.type,
                    sdp: sanitizeSdp(answerDescription.sdp)
                });
            }
        }

        if (this.signalling.remoteCandidates.length) {

            if (peer.peerConnection.remoteDescription) {
                const remoteCandidates = this.signalling.remoteCandidates;
                this.signalling.remoteCandidates = [];

                for (const candidate of remoteCandidates) {
                    await peer.peerConnection.addIceCandidate(JSON.parse(atob(candidate)));
                }
            }
        }
    }

    sendDataRaw(message: string, messageEvent: MessageEvent | null): void {
        for (const [_, peer] of this.peers) {
            if (messageEvent?.target === peer.dataChannel) {
                continue;
            }
            if (peer.dataChannel?.readyState === 'open') {
                peer.dataChannel?.send(message);
            }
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


// work around firefox bug
// https://bugzilla.mozilla.org/show_bug.cgi?id=1909443
function sanitizeSdp(sdp: string) {
    let allowedPayloads = new Set();
    let isRtpMedia = false;

    return sdp.split(/\r?\n/).filter(function(line:string) {
        if (line.startsWith('m=')) {
            const parts = line.trim().split(/\s+/);

            isRtpMedia = parts[2].includes('RTP');
            allowedPayloads = new Set(
                isRtpMedia ? parts.slice(3) : []
            );

            return true;
        }

        if (isRtpMedia) {
            const match = line.match(
                /^a=(?:rtcp-fb|fmtp):(\d+)(?:\s|$)/
            );

            if (match && !allowedPayloads.has(match[1])) {
                return false;
            }
        }

        return true;
    }).join('\r\n');
}
