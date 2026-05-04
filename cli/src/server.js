const mineflayer = require('mineflayer');
const pathfinderPkg = require('mineflayer-pathfinder');
const Vec3 = require('vec3').Vec3;
const http = require('http');
const util = require('util');

const [, , name, host, port, auth] = process.argv;
if (!name || !host || !port) {
    console.error('usage: server.js <name> <host> <port> [auth]');
    process.exit(2);
}

const bot = mineflayer.createBot({
    host,
    port: Number(port),
    username: name,
    auth: auth || 'offline',
});
bot.loadPlugin(pathfinderPkg.pathfinder);

// bot.say(text): orange-prefixed /tellraw if op'd (graceful degrade to plain chat if not).
// Long messages bypass the ~256-char chat wrap because /tellraw isn't subject to it.
const SAY_ORANGE = '#cc785c';
const SAY_BODY = '#bfbfbf';
bot.say = function say(text) {
    const name = bot.username || 'bot';
    const payload = JSON.stringify([
        { text: `<${name}> `, color: SAY_ORANGE },
        { text: String(text), color: SAY_BODY },
    ]);
    bot.chat(`/tellraw @a ${payload}`);
};

const events = [];
let seq = 0;
const waiters = new Set();
function emit(type, data) {
    events.push({ seq: ++seq, t: Date.now(), type, data });
    if (events.length > 2000) events.splice(0, events.length - 2000);
    for (const fn of waiters) fn();
}

bot.on('chat', (username, message) => {
    if (username === bot.username) return; // suppress self-echo
    emit('chat', { username, message });
});
bot.on('whisper', (username, message) => emit('whisper', { username, message }));
bot.on('death', () => {
    const p = bot.entity?.position;
    emit('death', { pos: p ? [p.x, p.y, p.z] : null });
});
bot.on('kicked', (reason) => emit('kicked', { reason }));
bot.on('error', (err) => emit('error', { message: err?.message || String(err) }));
bot.on('playerJoined', (p) => emit('playerJoined', { name: p.username }));
bot.on('playerLeft', (p) => emit('playerLeft', { name: p.username }));
bot.on('health', () => emit('health', { health: bot.health, food: bot.food }));
bot.on('sleep', () => emit('sleep', {}));
bot.on('wake', () => emit('wake', {}));
bot.on('entityHurt', (entity) => {
    if (entity === bot.entity) emit('hurt', { health: bot.health });
});

// Coalesce inventory slot updates into a single event per ~200ms tick.
let invPending = null;
let invTimer = null;
bot.on('spawn', () => {
    if (!bot.inventory.__mcbotHooked) {
        bot.inventory.__mcbotHooked = true;
        bot.inventory.on('updateSlot', (slot, oldItem, newItem) => {
            if (!invPending) invPending = {};
            const oldName = oldItem?.name, newName = newItem?.name;
            const oldCount = oldItem?.count || 0, newCount = newItem?.count || 0;
            if (oldName && oldName !== newName) invPending[oldName] = (invPending[oldName] || 0) - oldCount;
            if (newName) invPending[newName] = (invPending[newName] || 0) + newCount - (oldName === newName ? oldCount : 0);
            if (invTimer) return;
            invTimer = setTimeout(() => {
                const delta = {};
                for (const [k, v] of Object.entries(invPending)) if (v !== 0) delta[k] = v;
                invPending = null; invTimer = null;
                if (Object.keys(delta).length) emit('inventory', { delta });
            }, 2000);
        });
    }
});

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

async function handleEval(req, res) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const code = Buffer.concat(chunks).toString('utf8');

    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });

    const ac = new AbortController();
    req.on('close', () => {
        if (!res.writableEnded) ac.abort();
    });

    const log = (...args) => {
        const line = args.map((a) => (typeof a === 'string' ? a : util.inspect(a, { depth: 3 }))).join(' ');
        res.write(line + '\n');
    };
    const sandboxConsole = { log, error: log, warn: log, info: log };

    try {
        const fn = new AsyncFunction(
            'bot', 'mineflayer', 'pathfinder', 'Vec3', 'signal', 'console', 'require',
            code,
        );
        const result = await fn(bot, mineflayer, pathfinderPkg, Vec3, ac.signal, sandboxConsole, require);
        if (result !== undefined) {
            res.write('=> ' + util.inspect(result, { depth: 3, maxStringLength: 1000 }) + '\n');
        }
    } catch (err) {
        res.write('ERROR: ' + (err?.stack || String(err)) + '\n');
    } finally {
        if (ac.signal.aborted) {
            try { bot.pathfinder?.stop?.(); } catch {}
            try { bot.clearControlStates(); } catch {}
            try { res.write('[aborted]\n'); } catch {}
        }
        try { res.end(); } catch {}
    }
}

function handleEvents(req, res, url) {
    const sinceParam = url.searchParams.get('since');
    const stream = url.searchParams.get('stream') === '1';
    // When --since is absent: stream mode → live tail (only new events) so Monitor
    // isn't drowned in history; non-stream → snapshot of full buffer.
    const since = sinceParam !== null ? Number(sinceParam) : (stream ? seq : 0);
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8' });

    let last = since;
    const flush = () => {
        for (const e of events) {
            if (e.seq > last) {
                res.write(JSON.stringify(e) + '\n');
                last = e.seq;
            }
        }
    };
    flush();
    if (!stream) { res.end(); return; }

    const fn = () => flush();
    waiters.add(fn);
    const ka = setInterval(() => {
        try { res.write(':\n'); } catch {}
    }, 25000);
    req.on('close', () => {
        waiters.delete(fn);
        clearInterval(ka);
    });
}

async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    try {
        if (req.method === 'POST' && url.pathname === '/eval') return await handleEval(req, res);
        if (req.method === 'GET' && url.pathname === '/events') return handleEvents(req, res, url);
        if (req.method === 'POST' && url.pathname === '/shutdown') {
            res.end('bye\n');
            setTimeout(() => process.exit(0), 50);
            return;
        }
        res.writeHead(404); res.end('not found\n');
    } catch (e) {
        try { res.writeHead(500); res.end(String(e)); } catch {}
    }
}

bot.once('spawn', () => {
    const server = http.createServer(handle);
    server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        process.stdout.write(`READY ${addr.port}\n`);
    });
    emit('spawn', { pos: [bot.entity.position.x, bot.entity.position.y, bot.entity.position.z] });
});

bot.on('end', (reason) => {
    emit('end', { reason });
    setTimeout(() => process.exit(0), 100);
});

process.on('SIGTERM', () => {
    try { bot.quit('SIGTERM'); } catch {}
    setTimeout(() => process.exit(0), 500);
});
