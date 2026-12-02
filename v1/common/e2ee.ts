type Bytes = Uint8Array<ArrayBuffer>;

interface EncodedFrame {
    data: ArrayBuffer;
    type?: 'key' | 'delta' | 'empty'; // undefined for audio frames
}

interface TransformEvent extends Event {
    transformer: {
        readable: ReadableStream<EncodedFrame>;
        writable: WritableStream<EncodedFrame>;
        options: { operation: 'encrypt' | 'decrypt'; key: CryptoKey};
    };
}

type Controller = TransformStreamDefaultController<EncodedFrame>;

const IV_LEN = 12;

// ---------- helpers ----------

const START: Bytes = new Uint8Array([0, 0, 1]);
const CLEAR = 4; // NAL header + 3 bytes of slice header

function concat(parts: Bytes[]): Bytes {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
}

function trailingZeros(b: Bytes): number {
    let n = 0;
    for (let i = b.length - 1; i >= 0 && b[i] === 0 && n < 2; i--) n++;
    return n;
}

// Split an Annex B frame into NAL units (start codes removed)
function splitNals(d: Bytes): Bytes[] {
    const starts: number[] = [];
    for (let i = 0; i + 2 < d.length; i++) {
        if (d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 1) { starts.push(i + 3); i += 2; }
    }
    return starts.map((s, k) => {
        let e = k + 1 < starts.length ? starts[k + 1] - 3 : d.length;
        while (e > s && d[e - 1] === 0) e--; // zero belonging to a 4-byte start code
        return d.subarray(s, e);
    });
}

function escapeEp(src: Bytes, zeros = 0): Bytes {
    const out: number[] = [];
    for (const b of src) {
        if (zeros >= 2 && b <= 3) { out.push(3); zeros = 0; }
        out.push(b);
        zeros = b === 0 ? zeros + 1 : 0;
    }
    return Uint8Array.from(out);
}

function unescapeEp(src: Bytes, zeros = 0): Bytes {
    const out: number[] = [];
    for (const b of src) {
        if (zeros >= 2 && b === 3) { zeros = 0; continue; }
        out.push(b);
        zeros = b === 0 ? zeros + 1 : 0;
    }
    return Uint8Array.from(out);
}

// Only encrypt coded slices (NAL type 1 = non-IDR, 5 = IDR). SPS/PPS/SEI pass through.
const isSlice = (nal: Bytes) => {
    const t = nal[0] & 0x1f;
    return t === 1 || t === 5;
};

// ---------- audio (Opus): 1 byte clear, rest encrypted ----------

async function encryptAudio(frame: EncodedFrame, controller: Controller, key: CryptoKey) {
    if (!key) return;
    const data = new Uint8Array(frame.data);
    const header = data.subarray(0, 1);
    const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));

    const ct = new Uint8Array(await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: header }, key, data.subarray(1)));

    frame.data = concat([header, ct, iv]).buffer;
    controller.enqueue(frame);
}

async function decryptAudio(frame: EncodedFrame, controller: Controller, key: CryptoKey) {
    if (!key) return;
    const data = new Uint8Array(frame.data);
    const header = data.subarray(0, 1);
    const iv = data.subarray(data.length - IV_LEN);

    try {
        const pt = new Uint8Array(await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv, additionalData: header }, key,
            data.subarray(1, data.length - IV_LEN)));
        frame.data = concat([header, pt]).buffer;
        controller.enqueue(frame);
    } catch {
        // wrong key or tampered: drop
    }
}

// ---------- video (H264): per-NAL encryption ----------

async function encryptVideo(frame: EncodedFrame, controller: Controller, key: CryptoKey) {
    if (!key) return;
    const parts: Bytes[] = [];

    for (const nal of splitNals(new Uint8Array(frame.data))) {
        parts.push(START);
        if (!isSlice(nal) || nal.length <= CLEAR) { parts.push(nal); continue; }

        const header = nal.subarray(0, CLEAR);
        const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
        const ct = new Uint8Array(await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv, additionalData: header }, key, nal.subarray(CLEAR)));

        const payload = new Uint8Array(ct.length + IV_LEN + 1);
        payload.set(ct, 0);
        payload.set(iv, ct.length);
        payload[payload.length - 1] = 1; // NAL must not end on 0x00

        parts.push(header, escapeEp(payload, trailingZeros(header)));
    }

    frame.data = concat(parts).buffer;
    controller.enqueue(frame);
}

async function decryptVideo(frame: EncodedFrame, controller: Controller, key: CryptoKey) {
    if (!key) return;
    const parts: Bytes[] = [];

    try {
        for (const nal of splitNals(new Uint8Array(frame.data))) {
            parts.push(START);
            if (!isSlice(nal) || nal.length <= CLEAR) { parts.push(nal); continue; }

            const header = nal.subarray(0, CLEAR);
            const payload = unescapeEp(nal.subarray(CLEAR), trailingZeros(header));
            const body = payload.subarray(0, payload.length - 1); // drop trailer byte
            const iv = body.subarray(body.length - IV_LEN);
            const ct = body.subarray(0, body.length - IV_LEN);

            const pt = new Uint8Array(await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv, additionalData: header }, key, ct));
            parts.push(header, pt);
        }
    } catch {
        return; // wrong key or tampered: drop the whole frame
    }

    frame.data = concat(parts).buffer;
    controller.enqueue(frame);
}

// ---------- entry point ----------

(self as unknown as {
    onrtctransform: (event: TransformEvent) => void;
}).onrtctransform = (event) => {
    const { readable, writable } = event.transformer;
    const { operation, key } = event.transformer.options;
    const enc = operation === 'encrypt';

    const transform = (frame: EncodedFrame, c: Controller) => {
        const isAudio = frame.type === undefined; // audio frames have no `type`
        if (isAudio) return enc ? encryptAudio(frame, c, key) : decryptAudio(frame, c, key);
        return enc ? encryptVideo(frame, c, key) : decryptVideo(frame, c, key);
    };

    readable
        .pipeThrough(new TransformStream<EncodedFrame, EncodedFrame>({ transform }))
        .pipeTo(writable);
};
