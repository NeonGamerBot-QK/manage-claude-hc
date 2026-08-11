
export function rateLimit<T extends (...args: any[]) => any>(
    fn: T,
    intervalMs: number
): (...args: Parameters<T>) => Promise<Awaited<ReturnType<T>>> {
    let lastCalled: number | null = null;
    const queue: Array<{
        args: Parameters<T>;
        resolve: (value: Awaited<ReturnType<T>>) => void;
        reject: (reason: unknown) => void;
    }> = [];
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function processQueue() {
        if (queue.length === 0) return;
        const { args, resolve, reject } = queue.shift()!;
        lastCalled = Date.now();
        try {
            resolve(await fn(...args));
        } catch (err) {
            reject(err);
        }
        if (queue.length > 0) {
            timer = setTimeout(processQueue, intervalMs);
        } else {
            timer = null;
        }
    }

    return (...args: Parameters<T>): Promise<Awaited<ReturnType<T>>> => {
        return new Promise((resolve, reject) => {
            const now = Date.now();
            if (lastCalled === null || now - lastCalled >= intervalMs) {
                lastCalled = now;
                Promise.resolve(fn(...args)).then(resolve).catch(reject);
            } else {
                queue.push({ args, resolve, reject });
                if (timer === null) {
                    const delay = intervalMs - (now - lastCalled);
                    timer = setTimeout(processQueue, delay);
                }
            }
        });
    };
}