import * as webrtcElements from './common/webrtc.js';
import * as pageElements from './common/page.js';
import * as storageController from './storage.js';
import * as signalling from './common/signalling.js';

export async function meet(
    roomId: number,
    rooms: Map<string, webrtcElements.Room>,
    rtcConfiguration: RTCConfiguration
): Promise<void> {

    while (true) {
        const room = rooms.get(`${roomId}`)!;

        for (const [_,peer] of room.peers) {
            if ([
                'connected',
                'completed'
            ].indexOf(peer.peerConnection.iceConnectionState) === -1) {
                closePeer(roomId, peer.connectionId, rooms);
            }
        }

        if (room.meetingType === signalling.MeetingType.GUEST) {
            for (const [_,peer] of room.peers) {
                try {
                    await room.waitForIceClosed(peer);
                } catch (_)
                {}

                if (room.interruptMeet) {
                    return;
                }

                closePeer(roomId, peer.connectionId, rooms);
            }
        }

        room.signalling.restart();

        const peerConnectionId = room.getAndUpdatePeerConnectionId();

        if (room.signalling.accessKey) {
            if (room.meetingType === signalling.MeetingType.GUEST) {
                room.signalling.accessKey = '';
            }
        } else if (room.meetingType !== signalling.MeetingType.GUEST) {
            room.meetingType = null;
        }

        pageElements.appendPeer(room.id, peerConnectionId);

        await room.initializePeerConnection(peerConnectionId, rtcConfiguration);

        pageElements.setPeerProgress(room.id, peerConnectionId, 1);

        const peer = room.getPeer(peerConnectionId);

        peer.peerConnection.ontrack = async function (event) {
            const track = event.track;
            const stream = event.streams[0];

            try {
                await pageElements.setPeerMediaStream(room.id, peerConnectionId, stream);
            } catch (error) {
                console.error('ontrack():', error);
            }

            track.addEventListener('unmute', async () => {
                await pageElements.mediaPlayVideo(room.id, peerConnectionId, stream.id);
            });

            try {
                const echoStreamIndex = room.streamer.bind(track, stream, peer.peerConnection);
                await room.setEchoTrack(track, echoStreamIndex, peer.peerConnection);
            } catch (error) {
                room.streamer.unbind(track, peer.peerConnection);
                console.error('ontrack():', error);
            }

        // track.addEventListener('unmute', () =>
        //     pageElements.setRemoteVisible(this.id, peerConnectionId, track.kind, true));
        // track.addEventListener('mute', () =>
        //     pageElements.setRemoteVisible(this.id, peerConnectionId, track.kind, false));
        };
        peer.peerConnection.onicecandidate = (event) => {
            if (event.candidate === null) {
                room.signalling.localSessionDescription =
                        btoa(JSON.stringify(peer.peerConnection.localDescription));
            } else {
                room.signalling.localCandidates.push(btoa(JSON.stringify(event.candidate)));
            }
        };

        await room.ifHostPrepareOffer(peer);

        const storage = await storageController.load();
        if (!storage.rooms[room.signalling.id]) {
            storage.rooms[room.signalling.id] = {
                camera: room.cameraTrack != null,
                microphone: room.micTrack != null
            };
            await storageController.save(storage);
        };
        pageElements.setRoomHostId(room.id, room.signalling.id);
        pageElements.setRoomMediaControlEnabled(room.id, true);

        if (await room.waitForIceConnected(peer)) {
            pageElements.setPeerProgress(room.id, peerConnectionId, 4);
            // this is relevant for guest
            // because before this the transceivers were not ready
            // as for the host, it is probably a duplicate action
            if (room.placeholderVideoTrack) {
                await room.setPlaceholderVideoTrack(room.placeholderVideoTrack);
            }
            if (room.cameraTrack) {
                await room.setCameraTrack(room.cameraTrack);
            }
            if (room.micTrack) {
                await room.setMicTrack(room.micTrack);
            }

            peer.dataChannel!.onmessage = async (messageEvent) => {
                await onDataMessage(room.id, rooms, messageEvent);
            };

            if (storage.dataControlType === 1) {
                pageElements.showDataRawControl(room.id);
            } else if (storage.dataControlType === 2) {
                pageElements.showDataJoyControl(room.id);
            }
        }

        if (room.interruptMeet) {
            return;
        }
    }
}

export async function interruptMeet(
    roomId: number,
    rooms: Map<string, webrtcElements.Room>
): Promise<void> {
    const room = rooms.get(`${roomId}`)!;
    room.interruptMeet = true;

    const stepWait = 200;
    while (room.interruptMeet === true) {
        await new Promise(resolve => setTimeout(resolve, stepWait));
    }
}

export function interruptMeetReset(
    roomId: number,
    rooms: Map<string, webrtcElements.Room>
): boolean {
    const room = rooms.get(`${roomId}`)!;
    const result = room.interruptMeet;
    room.interruptMeet = false;
    return result;
}

async function listCameras(): Promise<MediaDeviceInfo[]> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    // ids are empty strings until camera permission has been granted
    return devices.filter(d => d.kind === 'videoinput' && d.deviceId);
}

export async function startCamera(
    roomId: number,
    rooms: Map<string, webrtcElements.Room>) {

    const room = rooms.get(`${roomId}`);
    if (!room) {
        return;
    }

    room.cameraTrack?.stop();

    const cameras = await listCameras();

    const stream = await (async () => {
        if (cameras.length === 0) {
            return await navigator.mediaDevices.getUserMedia({
                video: true
            });
        } else {
            const last = cameras.findIndex((item) => {
                return item.deviceId === room.cameraDeviceId;
            });
            const next = cameras[(last + 1) % cameras.length];
            return await navigator.mediaDevices.getUserMedia({
                video: { deviceId: { exact: next.deviceId } }
            });
        }
    })();

    const cameraTrack = stream.getVideoTracks()[0];
    room.cameraDeviceId = cameraTrack.getSettings().deviceId ?? '';

    await room.setCameraTrack(cameraTrack);

    if (room.placeholderVideoTrack) {
        room.placeholderVideoTrack.stop();
        room.placeholderVideoTrack = null;
    }
}

export async function stopCamera(roomId: number,
    rooms: Map<string, webrtcElements.Room>) {

    const room = rooms.get(`${roomId}`);
    if (!room) {
        return;
    }

    room.cameraTrack?.stop();

    if (room.micTrack) {
        room.cameraTrack = null;
        await room.setPlaceholderVideoTrack(webrtcElements.createPlaceholderVideoTrack());
    } else {
        await room.setCameraTrack(null);
    }
}

export async function startMic(roomId: number,
    rooms: Map<string, webrtcElements.Room>) {

    const room = rooms.get(`${roomId}`);
    if (!room) {
        return;
    }

    room.micTrack?.stop();

    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const micTrack = stream.getAudioTracks()[0];
    await room.setMicTrack(micTrack);

    if (!room.cameraTrack) {
        await room.setPlaceholderVideoTrack(webrtcElements.createPlaceholderVideoTrack());
    }
}

export async function stopMic(roomId: number,
    rooms: Map<string, webrtcElements.Room>) {

    const room = rooms.get(`${roomId}`);
    if (!room) {
        return;
    }

    room.micTrack?.stop();

    await room.setMicTrack(null);

    if (!room.cameraTrack) {
        await room.setPlaceholderVideoTrack(null);
    }
}

export function closePeer(roomId: number,
    peerConnectionId: number,
    rooms: Map<string, webrtcElements.Room>) {
    const room = rooms.get(`${roomId}`)!;

    const peer = room.peers.get(peerConnectionId)!;
    const peerConnection = peer.peerConnection;
    room.streamer.onClosePeer(peerConnection);
    peer.onClose();

    pageElements.closePeer(roomId, peerConnectionId);
    peerConnection.close();
    room.peers.delete(peerConnectionId);
}

export async function onDataMessage(roomId: number,
    rooms: Map<string, webrtcElements.Room>,
    messageEvent: MessageEvent): Promise<void> {

    const room = rooms.get(`${roomId}`)!;

    pageElements.roomSendDataRaw(roomId, await room.decryptMessage(messageEvent.data));
    room.sendDataRaw(messageEvent.data, messageEvent);
}
