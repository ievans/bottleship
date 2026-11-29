export interface RunningServer {
    base: string;
    stop(): Promise<void>;
}

export async function startTestServer(script: string, env: Record<string, string>): Promise<RunningServer> {
    const proc = Bun.spawn([process.execPath, script], {
        env: { ...process.env, ...env, PORT: "0" },
        stdout: "pipe",
        stderr: "inherit",
    });
    const stop = async () => {
        proc.kill();
        await proc.exited;
    };

    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    const startupTimeoutMs = 4000;
    let timedOut = false;
    const timeout = setTimeout(() => {
        timedOut = true;
        proc.kill();
    }, startupTimeoutMs);
    let output = "";
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) {
                if (timedOut) throw new Error(`Test server did not report its port within ${startupTimeoutMs}ms.\n${output}`);
                throw new Error(`Test server exited (${await proc.exited}) before reporting its port.\n${output}`);
            }
            output += decoder.decode(value, { stream: true });
            const port = /^Serving .* on http:\/\/0\.0\.0\.0:(\d+)\r?\n/m.exec(output)?.[1];
            if (port) return { base: `http://127.0.0.1:${port}`, stop };
        }
    } catch (error) {
        await stop();
        throw error;
    } finally {
        clearTimeout(timeout);
        reader.releaseLock();
    }
}
