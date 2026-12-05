type TransformOptions = {
    operation: 'encrypt' | 'decrypt';
    key: CryptoKey;
};

interface EncodedFrame {
    data: ArrayBuffer;
    type?: 'key' | 'delta' | 'empty'; // undefined for audio frames
}

interface RTCTransformEvent extends Event {
    transformer: {
        readable: ReadableStream<EncodedFrame>;
        writable: WritableStream<EncodedFrame>;
        options: { operation: 'encrypt' | 'decrypt'; key: CryptoKey};
    };
}

const IV_LENGTH = 12;
const GCM_TAG_LENGTH = 128;
const AUDIO_HEADER_LENGTH = 1;

const sendCounts = new Map<number, number>();

function findNALUIndices(data: Uint8Array): number[] {
    const result: number[] = [];
    let start = 0;
    let pos = 0;
    const searchLength = data.length - 2;

    while (pos < searchLength) {
        while (
            pos < searchLength &&
            !(data[pos] === 0 && data[pos + 1] === 0 && data[pos + 2] === 1)
        ) {
            pos++;
        }

        if (pos >= searchLength) {
            pos = data.length;
        }

        let end = pos;
        while (end > start && data[end - 1] === 0) {
            end--;
        }

        if (start === 0) {
            if (end !== start) {
                throw new Error('H.264 frame contains leading data');
            }
        } else {
            result.push(start);
        }

        start = pos = pos + 3;
    }

    return result;
}

function getH264HeaderLength(data: Uint8Array): number | null {
    const naluIndices = findNALUIndices(data);

    for (const index of naluIndices) {
        const naluType = data[index] & 0x1f;

        // IDR slice or non-IDR slice.
        if (naluType === 5 || naluType === 1) {
            // Keep the NALU start code, NALU header and first slice byte clear.
            return index + 2;
        }
    }

    // SPS/PPS-only frames have no slice payload to encrypt.
    return null;
}

// H.264 emulation-prevention bytes: insert 0x03 after two zeroes
// when the next byte is in the range 0x00..0x03.
function writeRbsp(input: Uint8Array): Uint8Array<ArrayBuffer> {
    let zeroCount = 0;
    const output: number[] = [];

    for (const byte of input) {
        if (zeroCount >= 2 && byte <= 3) {
            output.push(3);
            zeroCount = 0;
        }

        output.push(byte);
        zeroCount = byte === 0 ? zeroCount + 1 : 0;
    }

    return new Uint8Array(output);
}

function parseRbsp(input: Uint8Array): Uint8Array<ArrayBuffer> {
    const output: number[] = [];
    let zeroCount = 0;

    for (let index = 0; index != input.length; index++) {
        const byte = input[index];

        if (zeroCount >= 2 &&
            byte === 3 &&
            index + 1 < input.length &&
            input[index] <= 3) {

            zeroCount = 0;
            continue;
        }

        output.push(byte);
        zeroCount = byte === 0 ? zeroCount + 1 : 0;
    }

    return new Uint8Array(output);
}

function isVideoFrame(frame: RTCEncodedVideoFrame | RTCEncodedAudioFrame):
frame is RTCEncodedVideoFrame {
    return 'type' in frame;
}

function getHeaderLength(frame: RTCEncodedVideoFrame | RTCEncodedAudioFrame) {
    if (isVideoFrame(frame)) {
        const data = new Uint8Array(frame.data);
        return getH264HeaderLength(data);
    } else {
        return AUDIO_HEADER_LENGTH;
    }
}

function makeIV(frame: RTCEncodedVideoFrame | RTCEncodedAudioFrame): Uint8Array<ArrayBuffer> {
    const metadata = frame.getMetadata();
    const ssrc = metadata.synchronizationSource;
    const timestamp = metadata.rtpTimestamp;

    if (ssrc === undefined || timestamp === undefined) {
        throw new Error('Frame metadata is missing SSRC or RTP timestamp');
    }

    if (!sendCounts.has(ssrc)) {
        sendCounts.set(ssrc, Math.floor(Math.random() * 0xffff));
    }

    const count = sendCounts.get(ssrc)!;
    sendCounts.set(ssrc, count + 1);

    const iv = new Uint8Array(IV_LENGTH);
    const view = new DataView(iv.buffer);

    view.setUint32(0, ssrc);
    view.setUint32(4, timestamp);
    view.setUint32(8, timestamp - (count % 0xffff));

    return iv;
}
async function encryptFrame(
    frame: RTCEncodedVideoFrame | RTCEncodedAudioFrame,
    key: CryptoKey
): Promise<void> {
    const data = new Uint8Array(frame.data);
    const headerLength = getHeaderLength(frame);

    // No H.264 slice NALU: leave the frame unchanged.
    if (headerLength === null) return;

    const header = data.subarray(0, headerLength);
    const payload = data.subarray(headerLength);
    const iv = makeIV(frame);

    const ciphertext = new Uint8Array(
        await crypto.subtle.encrypt(
            {
                name: 'AES-GCM',
                iv,
                additionalData: header,
                tagLength: GCM_TAG_LENGTH
            },
            key,
            payload
        )
    );

    // LiveKit trailer: IV, IV length, KID.
    // KID is fixed at zero for this single-key implementation.
    let encryptedTail = new Uint8Array(
        ciphertext.length + IV_LENGTH + 2
    );

    encryptedTail.set(ciphertext, 0);
    encryptedTail.set(iv, ciphertext.length);
    encryptedTail[ciphertext.length + IV_LENGTH] = IV_LENGTH;
    encryptedTail[ciphertext.length + IV_LENGTH + 1] = 0;

    // LiveKit applies RBSP escaping to the encrypted H.264 tail.
    if (isVideoFrame(frame)) {
        encryptedTail = writeRbsp(encryptedTail);
    }

    const output = new Uint8Array(header.length + encryptedTail.length);
    output.set(header, 0);
    output.set(encryptedTail, header.length);

    frame.data = output.buffer;
}

async function decryptFrame(
    frame: RTCEncodedVideoFrame | RTCEncodedAudioFrame,
    key: CryptoKey
): Promise<void> {
    const data = new Uint8Array(frame.data);
    const headerLength = getHeaderLength(frame);

    if (headerLength === null) return;

    const header = data.subarray(0, headerLength);
    let encryptedTail = data.subarray(headerLength);

    // Undo H.264 RBSP escaping before reading the trailer.
    if (isVideoFrame(frame)) {
        encryptedTail = parseRbsp(encryptedTail);
    }

    if (encryptedTail.length < IV_LENGTH + 2 + 16) {
        throw new Error('Encrypted frame is too short');
    }

    const trailerOffset = encryptedTail.length - 2;
    const ivLength = encryptedTail[trailerOffset];

    if (ivLength !== IV_LENGTH) {
        throw new Error(`Unexpected IV length: ${ivLength}`);
    }

    // The last byte is the fixed KID (zero); no key lookup is performed.
    const ivOffset = trailerOffset - ivLength;
    if (ivOffset < 0) {
        throw new Error('Invalid encrypted frame trailer');
    }

    const iv = encryptedTail.subarray(ivOffset, trailerOffset);
    const ciphertext = encryptedTail.subarray(0, ivOffset);

    const plaintext = new Uint8Array(
        await crypto.subtle.decrypt(
            {
                name: 'AES-GCM',
                iv,
                additionalData: header,
                tagLength: GCM_TAG_LENGTH
            },
            key,
            ciphertext
        )
    );

    const output = new Uint8Array(header.length + plaintext.length);
    output.set(header, 0);
    output.set(plaintext, header.length);

    frame.data = output.buffer;
}

self.addEventListener('rtctransform', (eventRaw: Event) => {
    const event = eventRaw as RTCTransformEvent;
    const transformer = event.transformer;
    const options = transformer.options as TransformOptions;

    const transform = new TransformStream({
        async transform(
            frame: RTCEncodedVideoFrame | RTCEncodedAudioFrame,
            controller
        ) {
            try {
                if (options.operation === 'encrypt') {
                    await encryptFrame(frame, options.key);
                } else {
                    await decryptFrame(frame, options.key);
                }

                controller.enqueue(frame);
            } catch (error) {
                // Do not forward a frame that failed encryption/decryption.
                console.error('E2EE frame transform failed:', error);
            }
        }
    });

    transformer.readable
        .pipeThrough(transform)
        .pipeTo(transformer.writable)
        .catch((error: unknown) => {
            console.error('E2EE transform stream failed:', error);
        });
});
