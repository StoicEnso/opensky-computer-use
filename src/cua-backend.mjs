import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';

const exec = promisify(execFile);
const permissions = ['axTrusted', 'screenRecordingTrusted', 'eventPostingTrusted'];
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const reply = (code, error, extra) => ({ok: false, error_code: code, error, ...extra});

async function frontmostPid() {
  const front = (await exec('/usr/bin/lsappinfo', ['front'], {timeout: 1000})).stdout.trim();
  if (!front) return null;
  const {stdout} = await exec('/usr/bin/lsappinfo', ['info', '-only', 'pid', front], {timeout: 1000});
  return Number(stdout.match(/"pid"=(\d+)/)?.[1]) || null;
}

async function callDriver(binary, socket, tool, args, screenshot) {
  const cmd = ['call', '--socket', socket];
  if (screenshot) cmd.push('--screenshot-out-file', screenshot);
  cmd.push(tool, JSON.stringify(args));
  try {
    const {stdout} = await exec(binary, cmd, {
      timeout: 12000, maxBuffer: 1024 * 1024, env: {...process.env, DO_NOT_TRACK: '1'}
    });
    return JSON.parse(stdout);
  } catch (error) {
    // Cua may return a structured refusal with a nonzero status.
    if (typeof error.stdout === 'string') {
      try { return JSON.parse(error.stdout); } catch {}
    }
    throw Error('Cua Driver did not return a result. Check the configured daemon and its permissions.');
  }
}

export function createCuaBackend({home, status, readMode, listApps, env, call = callDriver, front = frontmostPid}) {
  const directory = path.join(home, 'cua-captures');

  async function config() {
    const binary = env.OPENSKY_CUA_DRIVER, socket = env.OPENSKY_CUA_SOCKET;
    const apps = new Set((env.OPENSKY_CUA_APPS ?? '').split(',').map(app => app.trim()).filter(Boolean));
    if (!binary || !socket || !path.isAbsolute(binary) || !path.isAbsolute(socket) || !apps.size)
      return {error: reply('cua_not_enabled', 'Configure the absolute Cua Driver binary and private socket, and opt in exact application bundle IDs.')};
    try {
      const info = await fs.stat(socket);
      if (!info.isSocket() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) throw Error();
      await fs.access(binary, constants.X_OK);
    } catch {
      return {error: reply('cua_unavailable', 'The configured executable and owner-only Cua Driver socket must be available. OpenSky does not start the driver.')};
    }
    return {binary, socket, apps};
  }

  async function windowFor(app, windowId) {
    const matches = (await listApps()).filter(entry => entry.id === app && entry.is_running);
    if (matches.length !== 1 || !matches[0].windows?.some(window => window.id === windowId)) return null;
    return matches[0].pid;
  }

  async function activeControl() {
    const daemon = await status();
    if (!daemon.running || daemon.cooperation_interlock !== true || !permissions.every(key => daemon[key] === true))
      return reply('cua_opensky_unavailable', 'OpenSky native 1.4.5 or later must be running with its normal macOS permissions.');
    if (daemon.stopped !== false) return reply('stopped', 'OpenSky is stopped. Resume explicitly before Cua input.');
    const mode = readMode();
    if (!mode.ok) return reply('cua_mode_unavailable', 'OpenSky cooperation state is unavailable.');
    return {daemon};
  }

  return async function cua(params = {}) {
    const selected = await config();
    if (selected.error) return selected.error;
    const {binary, socket, apps} = selected;
    if (params.action === 'status' || params.action === undefined) {
      try {
        const grants = await call(binary, socket, 'check_permissions', {prompt:false});
        if (grants.accessibility !== true || grants.screen_recording !== true)
          return reply('cua_permissions_required', 'Cua Driver needs its own Accessibility and Screen Recording grants.', {configured:true});
        return {ok: true, backend: 'cua', configured: true, allowed_apps: [...apps]};
      } catch {return reply('cua_unavailable','The configured Cua daemon did not answer.',{configured:true});}
    }
    const {action, app, window_id} = params;
    if (!['observe','click'].includes(action) || !apps.has(app) || !Number.isSafeInteger(window_id) || window_id <= 0)
      return reply('invalid_cua_target', 'Use observe or click with an opted-in app bundle ID and an exact running window ID from list_apps.');
    let dispatched = false;
    try {
      const control = await activeControl();
      if (control.ok === false) return control;
      const pid = await windowFor(app, window_id);
      if (!pid) return reply('cua_target_unavailable', 'The exact running window is no longer listed.');
      const initialFront = await front();
      if (!initialFront || initialFront === pid) return reply('cua_target_in_use', 'Cua preview requires an app other than the app you are using.');
      if (action === 'observe') {
        await fs.mkdir(directory, {recursive: true, mode: 0o700});
        // Bounded retention for this opt-in preview tool.
        for (const name of await fs.readdir(directory)) {
          if (!/^[a-f0-9-]{36}\.(png|json|used)$/.test(name)) continue;
          const file = path.join(directory,name);
          const info = await fs.stat(file).catch(()=>null);
          if (info && Date.now() - info.mtimeMs > 600000) await fs.unlink(file).catch(()=>{});
        }
        const receipt = randomUUID();
        const screenshot = path.join(directory, receipt + '.png');
        const session = 'opensky-' + receipt;
        let retained = false;
        try {
          const info = await call(binary, socket, 'get_window_state', {
            pid, window_id, session, include_screenshot: true, screenshot_format: 'png', max_elements: 32
          }, screenshot);
          if (info.pid !== pid || info.window_id !== window_id || typeof info.capture_id !== 'string' || !info.capture_id || !Number.isSafeInteger(info.screenshot_width)
            || !Number.isSafeInteger(info.screenshot_height))
            return reply('cua_capture_unavailable', 'Cua did not return an exact capture ID. Check the driver’s Accessibility and Screen Recording permissions.');
          const png = await fs.readFile(screenshot);
          if (png.length < 24 || png.subarray(0,8).toString('hex') !== '89504e470d0a1a0a'
            || png.readUInt32BE(16) !== info.screenshot_width || png.readUInt32BE(20) !== info.screenshot_height)
            return reply('cua_capture_unavailable', 'Cua screenshot dimensions could not be verified.');
          await fs.chmod(screenshot,0o600);
          await fs.writeFile(path.join(directory,receipt+'.json'),JSON.stringify({
            app, pid, window_id, session, capture_id: info.capture_id,
            width: info.screenshot_width, height: info.screenshot_height,
            daemonPid: control.daemon.pid, binary, socket, expires: Date.now()+30000
          }),{flag:'wx',mode:0o600});
          retained = true;
          return {ok: true, backend:'cua', app, pid, window_id, capture:receipt,
            screenshot:{path:screenshot,width:info.screenshot_width,height:info.screenshot_height},
            next_step:'If a supported Accessibility action is unavailable, use this capture for one background left click within 30 seconds. Re-observe its effect.'};
        } finally {
          if (!retained) {
            await fs.unlink(screenshot).catch(()=>{});
            await call(binary, socket, 'end_session', {session}).catch(()=>{});
          }
        }
      }
      const {capture,x,y} = params;
      if (typeof capture !== 'string' || !uuid.test(capture) || !Number.isFinite(x) || !Number.isFinite(y) || x<0 || y<0)
        return reply('invalid_cua_click','Provide a fresh OpenSky Cua capture and its nonnegative window-local screenshot coordinates.');
      const file = path.join(directory,capture+'.json');
      let receipt;
      try {
        receipt=JSON.parse(await fs.readFile(file,'utf8'));
        // Create an exclusive receipt across MCP/CLI processes before dispatch.
        await fs.writeFile(path.join(directory,capture+'.used'),'',{flag:'wx',mode:0o600});
        await fs.unlink(file);
      } catch {
        return reply('cua_capture_stale','The capture is missing or already used. Observe the exact window again.');
      }
      if (Date.now()>receipt.expires || receipt.app!==app || receipt.pid!==pid || receipt.window_id!==window_id
        || receipt.daemonPid!==control.daemon.pid || receipt.binary!==binary || receipt.socket!==socket
        || x>=receipt.width || y>=receipt.height)
        return reply('cua_capture_stale','The capture is expired, outside the window, or belongs to a different target. Observe again.');
      if (await windowFor(app,window_id)!==pid || await front()!==initialFront)
        return reply('cua_target_changed','The active application or target window changed. Observe the target again.');
      const latest=await activeControl();
      if (latest.ok===false)return latest;
      if (latest.daemon.pid!==receipt.daemonPid)
        return reply('cua_target_changed','The native service changed. Observe the target again.');
      dispatched=true;
      let effect;
      try {
        effect = await call(binary,socket,'click',{
          pid,window_id,session:receipt.session,capture_id:receipt.capture_id,x,y,
          button:'left',count:1,delivery_mode:'background',scope:'window'
        });
      } finally {
        await call(binary,socket,'end_session',{session:receipt.session}).catch(()=>{});
      }
      const sameFocus = await front()===initialFront;
      const delivered = ['confirmed','unverifiable','partial','suspected_noop'].includes(effect.effect);
      const fail = !sameFocus || effect.ok===false || effect.effect==='refused'||!delivered;
      return {ok: !fail,backend:'cua',effect:effect.effect??'unverified',focus_unchanged_at_return:sameFocus,
        ...(fail?{error_code: sameFocus ? (effect.code??effect.error?.code??'cua_click_unverified') : 'cua_focus_changed',error:'Cua could not verify background delivery. Inspect before continuing.'}:{}),
        verification_required:true,next_step:'Observe the exact window and verify the result before sending further input.'};
    } catch {
      return reply('cua_unavailable','Cua Driver or the exact window is unavailable.',{input_may_have_been_delivered:dispatched,
        next_step:dispatched?'Inspect the target before any retry.':'Check the configured Cua daemon and permissions.'});
    }
  };
}
