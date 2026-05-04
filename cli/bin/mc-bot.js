#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');

// Resolve the harness root by walking up from this file (cli/bin/mc-bot.js)
// — works regardless of where the user clones it.
const HARNESS_DIR = path.resolve(__dirname, '..', '..');
const REGISTRY = path.join(HARNESS_DIR, '.runtime', 'bots');
fs.mkdirSync(REGISTRY, { recursive: true });

const SERVER = path.join(__dirname, '..', 'src', 'server.js');

const HELP = `mc-bot — minecraft bot harness

usage:
  mc-bot start <name> [--host H] [--port P] [--auth offline|microsoft]
  mc-bot stop  <name>
  mc-bot list
  mc-bot eval  <name> '<js>'         (or pipe js on stdin)
  mc-bot tail  <name> [--since N] [--no-stream]
  mc-bot rcon  '<command>' [--host H] [--port P] [--password P]

bot registry: ${REGISTRY}
`;

function regPath(name) { return path.join(REGISTRY, name + '.json'); }
function logPath(name) { return path.join(REGISTRY, name + '.log'); }
function readReg(name) {
    try { return JSON.parse(fs.readFileSync(regPath(name), 'utf8')); }
    catch { return null; }
}
function isAlive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

function parseFlags(args) {
    const f = { _: [] };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a.startsWith('--')) {
            const k = a.slice(2);
            const next = args[i + 1];
            if (next === undefined || next.startsWith('--')) { f[k] = true; }
            else { f[k] = next; i++; }
        } else f._.push(a);
    }
    return f;
}

async function start(name, opts) {
    const existing = readReg(name);
    if (existing && isAlive(existing.pid)) die(`bot ${name} already running (pid ${existing.pid})`);

    const out = fs.openSync(logPath(name), 'a');
    const child = spawn(process.execPath, [SERVER, name, opts.host, String(opts.port), opts.auth], {
        detached: true,
        stdio: ['ignore', 'pipe', out],
        cwd: path.join(__dirname, '..'),
    });

    await new Promise((resolve, reject) => {
        let buf = '';
        const onData = (chunk) => {
            buf += chunk.toString();
            const m = buf.match(/READY (\d+)/);
            if (m) {
                const port = Number(m[1]);
                fs.writeFileSync(regPath(name), JSON.stringify({
                    name, pid: child.pid, port,
                    host: opts.host, mcPort: opts.port, auth: opts.auth,
                    started: Date.now(),
                }, null, 2));
                child.stdout.removeAllListeners('data');
                child.unref();
                console.log(`${name} started: pid=${child.pid} port=${port} mc=${opts.host}:${opts.port}`);
                resolve();
            }
        };
        child.stdout.on('data', onData);
        child.on('exit', (code) => reject(new Error(`bot exited before ready (code ${code}); see ${logPath(name)}`)));
        setTimeout(() => reject(new Error('timeout waiting for spawn')), 60000);
    });
}

function stop(name) {
    const r = readReg(name);
    if (!r) die(`no bot named ${name}`);
    try { process.kill(r.pid, 'SIGTERM'); } catch {}
    fs.unlinkSync(regPath(name));
    console.log(`${name} stopped`);
}

function list() {
    const files = fs.readdirSync(REGISTRY).filter((f) => f.endsWith('.json'));
    if (files.length === 0) { console.log('(no bots)'); return; }
    for (const f of files) {
        const r = JSON.parse(fs.readFileSync(path.join(REGISTRY, f), 'utf8'));
        const status = isAlive(r.pid) ? 'alive' : 'dead';
        console.log(`${r.name}\t${status}\tpid=${r.pid}\tport=${r.port}\tmc=${r.host}:${r.mcPort}`);
    }
}

function evalCmd(name, code) {
    const r = readReg(name);
    if (!r) die(`no bot named ${name}`);
    if (!isAlive(r.pid)) die(`bot ${name} is not alive (pid ${r.pid})`);

    const req = http.request({
        host: '127.0.0.1', port: r.port, path: '/eval', method: 'POST',
        headers: { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(code) },
    }, (res) => {
        res.pipe(process.stdout);
        res.on('end', () => process.exit(0));
    });
    req.on('error', (e) => die(e.message));
    const onSig = () => { req.destroy(); process.exit(130); };
    process.on('SIGINT', onSig);
    process.on('SIGTERM', onSig);
    req.end(code);
}

function tail(name, opts) {
    const r = readReg(name);
    if (!r) die(`no bot named ${name}`);
    if (!isAlive(r.pid)) die(`bot ${name} is not alive (pid ${r.pid})`);

    const stream = opts.stream === false ? '0' : '1';
    const params = new URLSearchParams({ stream });
    if (opts.since !== undefined) params.set('since', String(opts.since));
    const req = http.request({
        host: '127.0.0.1', port: r.port,
        path: `/events?${params}`,
        method: 'GET',
    }, (res) => {
        // Strip server keepalive lines (`:`) so they don't surface as Monitor notifications.
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
            buf += chunk;
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, i);
                buf = buf.slice(i + 1);
                if (line && line !== ':') process.stdout.write(line + '\n');
            }
        });
        res.on('end', () => {
            if (buf && buf !== ':') process.stdout.write(buf);
            process.exit(0);
        });
    });
    req.on('error', (e) => die(e.message));
    req.end();
}

function rcon(host, port, password, command) {
    const net = require('net');
    return new Promise((resolve, reject) => {
        const sock = net.createConnection(port, host);
        let buf = Buffer.alloc(0);
        let lastReply = '';

        const send = (id, type, body) => {
            const payload = Buffer.from(body + '\0\0', 'utf8');
            const header = Buffer.alloc(12);
            header.writeInt32LE(payload.length + 8, 0);
            header.writeInt32LE(id, 4);
            header.writeInt32LE(type, 8);
            sock.write(Buffer.concat([header, payload]));
        };

        sock.on('connect', () => { send(1, 3, password); send(2, 2, command); });
        sock.on('error', reject);
        sock.on('data', (chunk) => {
            buf = Buffer.concat([buf, chunk]);
            while (buf.length >= 4) {
                const len = buf.readInt32LE(0);
                if (buf.length < 4 + len) break;
                const id = buf.readInt32LE(4);
                const body = buf.slice(12, 4 + len - 2).toString('utf8');
                buf = buf.slice(4 + len);
                if (id === 2) { lastReply = body; sock.end(); resolve(lastReply); }
            }
        });
        sock.on('close', () => resolve(lastReply));
    });
}

function die(msg) { console.error(msg); process.exit(1); }

(async () => {
    const cmd = process.argv[2];
    const args = process.argv.slice(3);
    const f = parseFlags(args);

    if (!cmd || cmd === '-h' || cmd === '--help') { console.log(HELP); return; }
    if (cmd === 'start') {
        const name = f._[0]; if (!name) die('start: missing <name>');
        await start(name, {
            host: f.host || 'localhost',
            port: Number(f.port || 25565),
            auth: f.auth || 'offline',
        });
        return;
    }
    if (cmd === 'stop') { const name = f._[0]; if (!name) die('stop: missing <name>'); stop(name); return; }
    if (cmd === 'list') { list(); return; }
    if (cmd === 'eval') {
        const name = f._[0]; if (!name) die('eval: missing <name>');
        let code = f._[1];
        if (code === undefined) {
            if (process.stdin.isTTY) die('eval: pass code as arg or pipe on stdin');
            code = fs.readFileSync(0, 'utf8');
        }
        evalCmd(name, code);
        return;
    }
    if (cmd === 'tail') {
        const name = f._[0]; if (!name) die('tail: missing <name>');
        tail(name, {
            since: f.since !== undefined ? Number(f.since) : undefined,
            stream: f['no-stream'] ? false : true,
        });
        return;
    }
    if (cmd === 'rcon') {
        const command = f._[0]; if (!command) die('rcon: missing <command>');
        const reply = await rcon(
            f.host || 'localhost',
            Number(f.port || 25575),
            f.password || 'botadmin',
            command,
        );
        if (reply) process.stdout.write(reply + '\n');
        return;
    }
    die(`unknown command: ${cmd}\n\n${HELP}`);
})().catch((e) => die(e.stack || String(e)));
