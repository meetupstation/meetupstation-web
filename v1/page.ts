import * as pageElements from './common/page.js';
import * as webrtcElements from './common/webrtc.js';
import * as webrtc from './webrtc.js';
import * as storageController from './storage.js';

const rooms: Map<string, webrtcElements.Room> = new Map();
let nextRoomId = 0;

export async function newRoom(rooms: Map<string, webrtcElements.Room>): Promise<void> {
    const roomId = nextRoomId;
    ++nextRoomId;

    const hostId = pageElements.getHostId();
    const storage = await storageController.load();

    rooms.set(
        `${roomId}`,
        new webrtcElements.Room(roomId,
            hostId,
            storage.signalServer,
            storage.echoStreamsCount,
            await storage.e2ekeyRaw())
    );

    pageElements.newRoom(roomId);
    pageElements.setRoomHostId(roomId, hostId);

    const storageRoom = storage.rooms[hostId];
    if (storageRoom) {
        if (storageRoom.camera) {
            pageElements.setRoomCameraChecked(roomId, true);
            await roomToggleCamera(roomId);
        }
        if (storageRoom.microphone) {
            pageElements.setRoomMicChecked(roomId, true);
            await roomToggleMic(roomId);
        }
    }

    while (true) {
        try {
            pageElements.clearErrorMessage(roomId);
            await webrtc.meet(roomId,
                rooms,
                storage.rtcConfiguration);
        } catch (error) {
            const message = String(error);
            pageElements.setErrorMessage(roomId, message);
        }
        if (webrtc.interruptMeetReset(roomId, rooms)) {
            break;
        }
    }
}

export async function deleteRoom(
    roomId: number,
    rooms: Map<string, webrtcElements.Room>
): Promise<void> {
    await webrtc.interruptMeet(roomId, rooms);

    const room = rooms.get(`${roomId}`)!;
    const roomSignallingId = room.signalling.id;

    for (const [_,peer] of room.peers) {
        webrtc.closePeer(roomId, peer.connectionId, rooms);
    }
    room.peers.clear();

    room.placeholderVideoTrack?.stop();
    room.cameraTrack?.stop();
    room.micTrack?.stop();

    room.setPlaceholderVideoTrack(null);
    room.setCameraTrack(null);
    room.setMicTrack(null);

    rooms.delete(`${roomId}`);

    pageElements.deleteRoom(roomId);

    const deleteFromStorage = (() => {
        for (const [_, room] of rooms) {
            if (room.signalling.id === roomSignallingId) {
                return false;
            }
        }
        return true;
    })();

    if (deleteFromStorage) {
        const storage = await storageController.load();
        delete storage.rooms[roomSignallingId];
        await storageController.save(storage);
    }
}

export async function settingsToggle(self: HTMLInputElement): Promise<void> {
    if (self.checked) {
        try {
            const storage = await storageController.load();
            pageElements.setSettings(storageController.saveSerialize(storage));
        } catch (error) {
            console.error('while loading settings:', error);
            self.checked = false;
        }
    } else {
        try {
            const storage = storageController.loadSerialized(pageElements.getSettings());
            await storageController.save(storage);
        } catch (error) {
            console.error('while loading settings:', error);
            self.checked = true;
        }
    }
}

export async function roomToggleCamera(
    roomId: number) {
    const checked = pageElements.getRoomCameraChecked(roomId);
    try {
        if (checked) {
            await webrtc.startCamera(roomId, rooms);
        } else {
            await webrtc.stopCamera(roomId, rooms);
        }
    } catch (error) {
        const message = String(error);
        pageElements.setErrorMessage(roomId, message);
        pageElements.setRoomCameraChecked(roomId, !checked);
    }
}

export async function roomToggleMic(
    roomId: number) {
    const checked = pageElements.getRoomMicChecked(roomId);
    try {
        if (checked) {
            await webrtc.startMic(roomId, rooms);
        } else {
            await webrtc.stopMic(roomId, rooms);
        }
    } catch (error) {
        const message = String(error);
        pageElements.setErrorMessage(roomId, message);
        pageElements.setRoomMicChecked(roomId, !checked);
    }
}

export async function roomSendDataRaw(
    roomId: number,
    message: string): Promise<void> {
    try {
        const room = rooms.get(`${roomId}`)!;
        room.sendDataRaw(await room.encryptMessage(message), null);
        pageElements.roomSendDataRaw(roomId, message);
    } catch (error) {
        const message = String(error);
        pageElements.setErrorMessage(roomId, message);
    }
}

// document.getElementById('hostId')!.addEventListener('keydown', async function(event) {
//     if (event.key === 'Enter') {
//         event.preventDefault();

//         await newRoom(rooms);
//     }
// });

document.addEventListener('keydown', async function(event) {
    const target = event.target as HTMLInputElement;

    if (target.id === 'hostId' && event.key === 'Enter') {
        event.preventDefault();

        await newRoom(rooms);
        return;
    }

    if (target.className === 'sendDataRaw' && event.key === 'Enter') {
        event.preventDefault();

        const roomId = getComputedStyle(target).getPropertyValue('--vroomid').trim();
        const roomIdNum = Number.parseInt(roomId);
        await roomSendDataRaw(roomIdNum, target.value);
        target.value = '';
        return;
    }
});

document.addEventListener('click', async (event) => {
    const settingsToggleElement = (event.target as HTMLInputElement).closest('input#settingsToggle') as HTMLInputElement;
    if (settingsToggleElement) {
        await settingsToggle(settingsToggleElement);
        return;
    }
    const newRoomButton = (event.target as HTMLButtonElement).closest('button#newRoomButton');
    if (newRoomButton) {
        await newRoom(rooms);
        return;
    }
    const cameraToggle = (event.target as HTMLInputElement).closest('input.cameraToggle') as HTMLInputElement;
    if (cameraToggle) {
        const storage = await storageController.load();
        const roomId = getComputedStyle(cameraToggle).getPropertyValue('--vroomid').trim();
        const roomIdNum = Number.parseInt(roomId);
        const storageRoom = storage.rooms[pageElements.getRoomHostId(roomIdNum)];
        if (storageRoom) {
            await roomToggleCamera(roomIdNum);
            storageRoom.camera = !storageRoom.camera;
        }
        await storageController.save(storage);
        return;
    }
    const micToggle = (event.target as HTMLInputElement).closest('input.micToggle') as HTMLInputElement;
    if (micToggle) {
        const storage = await storageController.load();
        const roomId = getComputedStyle(micToggle).getPropertyValue('--vroomid').trim();
        const roomIdNum = Number.parseInt(roomId);
        const storageRoom = storage.rooms[pageElements.getRoomHostId(roomIdNum)];
        if (storageRoom) {
            await roomToggleMic(roomIdNum);
            storageRoom.microphone = !storageRoom.microphone;
        }
        await storageController.save(storage);
        return;
    }
    const closeRoomButton = (event.target as HTMLButtonElement).closest('button.closeRoomButton');
    if (closeRoomButton) {
        const roomId = getComputedStyle(closeRoomButton).getPropertyValue('--vroomid').trim();
        const roomIdNum = Number.parseInt(roomId);
        await deleteRoom(roomIdNum, rooms);
        return;
    }
    const audioToggle = (event.target as HTMLInputElement).closest('input.audioToggle') as HTMLInputElement;
    if (audioToggle) {
        const roomId = getComputedStyle(audioToggle).getPropertyValue('--vroomid').trim();
        const roomIdNum = Number.parseInt(roomId);

        const peerConnectionId = getComputedStyle(audioToggle).getPropertyValue('--vpeerconnectionid').trim();
        const peerConnectionIdNum = Number.parseInt(peerConnectionId);

        const streamId = getComputedStyle(audioToggle).getPropertyValue('--vstreamid').trim();

        await pageElements.mediaToggleAudio(roomIdNum, peerConnectionIdNum, streamId);
        return;
    }
    const videoPlayButton = (event.target as HTMLButtonElement).closest('button.videoPlayButton') as HTMLButtonElement;
    if (videoPlayButton) {
        const roomId = getComputedStyle(videoPlayButton).getPropertyValue('--vroomid').trim();
        const roomIdNum = Number.parseInt(roomId);

        const peerConnectionId = getComputedStyle(videoPlayButton).getPropertyValue('--vpeerconnectionid').trim();
        const peerConnectionIdNum = Number.parseInt(peerConnectionId);

        const streamId = getComputedStyle(videoPlayButton).getPropertyValue('--vstreamid').trim();

        await pageElements.mediaPlayVideo(roomIdNum, peerConnectionIdNum, streamId);
        return;
    }
});

async function main(): Promise<void> {
    const storage = await storageController.load();
    await storageController.save(storage);

    for (const room in storage.rooms) {
        pageElements.setHostId(room);
        newRoom(rooms); // don't await, let continue to next rooms if any
    }
}

main();
