export enum MeetingType {
    HOST,
    GUEST
};

export class SignallingScope {
    id: string = '';
    accessKey: string = '';
    server: string;

    complete: boolean = false;
    localSessionDescription: string = '';
    localCandidates: string[] = [];
    remoteSessionDescription: string = '';
    remoteCandidates: string[] = [];

    streamCount: number;
    key: CryptoKey | null = null;

    constructor(id: string,
        server: string,
        streamCount: number) {
        this.id = id;
        this.accessKey = '';
        this.server = server;
        this.streamCount = streamCount;
    }

    restart() {
        this.complete = false;
        this.localSessionDescription = '';
        this.localCandidates = [];
        this.remoteSessionDescription = '';
        this.remoteCandidates = [];
    }

    location(suffix: string): string {
        return (this.server ? this.server + '/' : '') + suffix;
    }

    async hostPost(): Promise<void> {

        const body = {
            id: this.id,
            description: this.localSessionDescription,
            candidates: this.localCandidates,
            accessKey: this.accessKey
        };
        this.localSessionDescription = '';
        this.localCandidates = [];

        try {
            const hostSignal = await fetch(
                this.location('api/host'),
                {
                    method: 'POST',
                    body: JSON.stringify(body),
                    headers: {
                        'Content-type': 'application/json; charset=UTF-8'
                    }
                }
            );

            if (!hostSignal.ok) {
                throw new Error('posting host signal: room is already being negotiated at the moment');
            }

            const hostSignalJson = await hostSignal.json();

            this.id = hostSignalJson.id;
            this.accessKey = hostSignalJson.accessKey;
        } catch (error) {
            this.localSessionDescription = body.description || this.localSessionDescription;
            const candidates = this.localCandidates;
            this.localCandidates = body.candidates;
            for (const candidate of candidates) {
                this.localCandidates.push(candidate);
            }
            throw error;
        }
    }

    async hostGet(): Promise<void> {
        if (this.remoteSessionDescription) {
            return;
        }

        const q = new URLSearchParams({ id: this.id, accessKey: this.accessKey });
        const hostSignal =
            await fetch(this.location(`api/host?${q}`),{method: 'GET'});
        if (!hostSignal.ok) {
            this.complete = true;
            throw new Error('getting host signal: room is not found or already being negotiated at the moment');
        }

        const hostSignalJson = await hostSignal.json();

        this.remoteSessionDescription = hostSignalJson.description;
        this.remoteCandidates.push(...(hostSignalJson.candidates ?? []));
        this.accessKey = hostSignalJson.accessKey;
    }

    async guestPost(): Promise<void> {

        const body = {
            id: this.id,
            description: this.localSessionDescription,
            candidates: this.localCandidates,
            accessKey: this.accessKey
        };
        this.localSessionDescription = '';
        this.localCandidates = [];

        try {
            const guestSignal = await fetch(
                this.location('api/guest'),
                {
                    method: 'POST',
                    body: JSON.stringify(body),
                    headers: {
                        'Content-type': 'application/json; charset=UTF-8'
                    }
                }
            );

            if (!guestSignal.ok) {
                this.complete = true;
                throw new Error('posting guest signal: room is not found or already being negotiated at the moment');
            }

            //const guestSignalJson =
            await guestSignal.json();
        } catch (error) {
            this.localSessionDescription = body.description || this.localSessionDescription;
            const candidates = this.localCandidates;
            this.localCandidates = body.candidates;
            for (const candidate of candidates) {
                this.localCandidates.push(candidate);
            }
            throw error;
        }
    }

    async guestGet(): Promise<void> {

        const q = new URLSearchParams({ id: this.id, accessKey: this.accessKey });
        const guestSignal =
            await fetch(this.location(`api/guest?${q}`),{method: 'GET'});
        if (!guestSignal.ok) {
            throw new Error('getting guest signal: room is not found or already being negotiated at the moment');
        }

        const guestSignalJson = await guestSignal.json();

        this.remoteSessionDescription = guestSignalJson.description;
        this.remoteCandidates.push(...(guestSignalJson.candidates ?? []));
    }
}
