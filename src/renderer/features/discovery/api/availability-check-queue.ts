type CheckJob = { priority: () => number; run: () => void };
const waiting: CheckJob[] = [];
let active = 0;
const MAX_ACTIVE = 2;

/** Keep background library checks from filling MusicBrainz's serialized request queue. */
export function runAvailabilityCheck<T>(
    work: () => Promise<T>,
    signal: AbortSignal,
    priority: () => number = () => 0,
): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const cancel = () => {
            const index = waiting.indexOf(job);
            if (index >= 0) waiting.splice(index, 1);
            reject(signal.reason ?? new Error('Availability check cancelled.'));
        };
        const job: CheckJob = {
            priority,
            run: () => {
                signal.removeEventListener('abort', cancel);
                active += 1;
                void work()
                    .then(resolve, reject)
                    .finally(() => {
                        active -= 1;
                        waiting.sort((a, b) => b.priority() - a.priority());
                        const next = waiting.shift();
                        next?.run();
                    });
            },
        };
        if (signal.aborted) {
            cancel();
        } else if (active < MAX_ACTIVE) {
            job.run();
        } else {
            waiting.push(job);
            signal.addEventListener('abort', cancel, { once: true });
        }
    });
}
