#!/usr/bin/env node
// PreToolUse hook on Bash: reject foreground calls without an explicit timeout ≤ 3000ms.
// Forces long-running blocking work through Monitor so reactive events keep flowing.
// run_in_background calls are exempt — they don't block the main loop, so they
// can wait as long as they need (e.g. polling for a server-boot "Done" line).
let buf = '';
process.stdin.on('data', (c) => (buf += c));
process.stdin.on('end', () => {
    let input;
    try { input = JSON.parse(buf); }
    catch { process.exit(0); } // malformed → don't block
    const args = input?.tool_input || {};
    if (args.run_in_background === true) process.exit(0);
    const t = args.timeout;
    if (typeof t !== 'number') {
        process.stderr.write(
            'Bash requires an explicit timeout ≤ 3000ms. ' +
            'For long-running commands (mc-bot eval, mc-bot tail, builds, anything streamy), use Monitor.\n'
        );
        process.exit(2);
    }
    if (t > 3000) {
        process.stderr.write(
            `Bash timeout ${t}ms exceeds the 3000ms limit. Use Monitor for anything that may take longer.\n`
        );
        process.exit(2);
    }
    process.exit(0);
});
