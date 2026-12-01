export class Storage {
    rooms: {
        [id: string]: {
            camera: boolean,
            microphone: boolean
        }
    } = Object.create(null);
    rtcConfiguration: RTCConfiguration = {
        iceServers: [],
        iceTransportPolicy: 'all'
    };
    echoStreamsCount: number = 0;
    e2eKey: string = '';
    signalServer: string = '';

    async e2ekeyRaw(): Promise<CryptoKey|null> {
        if (this.e2eKey) {
            try {
                return await stringToKey(this.e2eKey);
            } catch (_) {
                this.e2eKey = '';
                return null;
            }
        } else {
            return null;
        }
    }
}

const parameterKey: string = 'storage';

function encodeBase64Url(bytes: Uint8Array): string {
    let binary = '';
    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }
    return btoa(binary)
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replace(/=+$/, '');
}

function decodeBase64Url(encoded: string): Uint8Array<ArrayBuffer> {
    const base64 = encoded.replaceAll('-', '+').replaceAll('_', '/');
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function loadSerialized(serialized: string): Storage {
    const storage: Storage = new Storage();
    const parsed = JSON.parse(serialized);

    if (parsed.rtcConfiguration) {
        storage.rtcConfiguration = {
            iceServers: []
        };

        switch (parsed.rtcConfiguration.iceTransportPolicy) {
        // case 'public': deprecated
        //     storage.rtcConfiguration.iceTransportPolicy = parsed.rtcConfiguration.iceTransportPolicy;
        //     break;
        case 'relay':
            storage.rtcConfiguration.iceTransportPolicy = parsed.rtcConfiguration.iceTransportPolicy;
            break;
        default:
            storage.rtcConfiguration.iceTransportPolicy = 'all';
        }

        if (Array.isArray(parsed.rtcConfiguration.iceServers)) {
            for (const iceServer of parsed.rtcConfiguration.iceServers) {
                const iceServerNew: RTCIceServer = {
                    urls: []
                };

                if (typeof(iceServer.urls) === 'string') {
                    iceServerNew.urls = iceServer.urls;
                } else if (Array.isArray(iceServer.urls)) {
                    iceServerNew.urls = [];
                    for (const url of iceServer.urls) {
                        if (typeof(url) === 'string' && url) {
                            iceServerNew.urls.push(url);
                        }
                    }
                }

                if (typeof(iceServer.username) === 'string') {
                    iceServerNew.username = iceServer.username;
                }

                if (typeof(iceServer.credential) === 'string') {
                    iceServerNew.credential = iceServer.credential;
                }

                if (iceServerNew.urls.length) {
                    storage.rtcConfiguration.iceServers!.push(iceServerNew);
                }
            }
        }
    }

    if (parsed.rooms) {
        if (Array.isArray(parsed.rooms)) {
            for (const room of parsed.rooms) {
                if (typeof(room) === 'string' && room) {
                    storage.rooms[room] = {
                        camera: false,
                        microphone: false
                    };
                }
            }
        } else if (typeof(parsed.rooms) === 'object' &&
                    parsed.rooms !== null) {
            for (const hostId in parsed.rooms) {
                const room : {
                    camera: boolean,
                    microphone: boolean
                } = parsed.rooms[hostId];

                if (typeof(room) === 'object' &&
                    room !== null &&
                    typeof(room.camera) === 'boolean' &&
                    typeof(room.microphone) === 'boolean') {
                    storage.rooms[hostId] = {
                        camera: room.camera,
                        microphone: room.microphone
                    };
                }
            }
        }
    }

    if (parsed.echoStreamsCount && typeof(parsed.echoStreamsCount) === 'number') {
        storage.echoStreamsCount = Math.max(0, Number.parseInt(parsed.echoStreamsCount));
    }

    if (parsed.e2eKey && typeof(parsed.e2eKey) === 'string') {
        storage.e2eKey = parsed.e2eKey;
    }

    if (parsed.signalServer && typeof(parsed.signalServer) === 'string') {
        storage.signalServer = parsed.signalServer;
    }

    return storage;
}

export async function load(): Promise<Storage> {
    const storage: Storage = new Storage();
    const queryParams = new URLSearchParams(window.location.search);
    const fragmentParams = new URLSearchParams(window.location.hash.slice(1));
    const storageParameter = fragmentParams.get(parameterKey) ?? queryParams.get(parameterKey);

    if (storageParameter) {
        try {
            // const decoded = new TextDecoder().decode(Uint8Array.fromBase64(storageParameter, { alphabet: 'base64url' }));
            const decoded = new TextDecoder().decode(decodeBase64Url(storageParameter));
            return loadSerialized(decoded);
        } catch (error) {
            console.error('while parsing storage parameter:', error);
            throw error;
        }
    } else {
        // const key = await crypto.subtle.generateKey(
        //     { name: 'AES-GCM', length: 128 },
        //     true,
        //     ['encrypt', 'decrypt']);
        // storage.e2eKey = await keyToString(key);
        // storage.e2eKey = '';
    }

    return storage;
}

export function saveSerialize(storage: Storage): string {
    const jsonString = JSON.stringify(storage, null, 2);
    return jsonString;
}

export async function save(storage: Storage): Promise<void> {
    // const encoded = new TextEncoder().encode(saveSerialize(storage)).toBase64({ alphabet: 'base64url', omitPadding: true });
    try {
        await storage.e2ekeyRaw();
    } catch (_) {
        const key = await crypto.subtle.generateKey(
            { name: 'AES-GCM', length: 128 },
            true,
            ['encrypt', 'decrypt']);
        storage.e2eKey = await keyToString(key);
    }
    const encoded = encodeBase64Url(new TextEncoder().encode(saveSerialize(storage)));

    const fragmentParams = new URLSearchParams(window.location.hash.slice(1));
    fragmentParams.set(parameterKey, encoded);

    try {
        const newUrl = `${window.location.pathname}${window.location.search}#${fragmentParams.toString()}`;
        window.history.replaceState({}, '', newUrl);
    } catch (error) {
        console.error('while saving storage parameter:', error);
        throw error;
    }
}

async function keyToString(key: CryptoKey): Promise<string> {
    return encodeBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
}

async function stringToKey(key: string): Promise<CryptoKey> {
    return crypto.subtle.importKey(
        'raw',
        decodeBase64Url(key),
        { name: 'AES-GCM' },
        false,
        ['encrypt', 'decrypt']);
}
