// A Starlink dish beyond a gateway's wired uplink, as a Pulzr gateway
// accessory (Pulzr docs, "Gateway accessories"). UNTESTED: written without a
// dish, against the community's record of its local API and a mock
// (mock/dish.py). See README.md.
//
// The dish answers gRPC, unauthenticated, at 192.168.100.1:9200 on the
// network it feeds: one unary call, SpaceX.API.Device.Device/Handle, takes a
// Request with one of its oneof members set and answers a Response with the
// matching one. The gateway makes the call (`ip.grpc`); the host encodes and
// decodes the protobuf (`pulzr.pb`, pulzr-codec 0.2.1 and later); this file
// only says which message and what the answer means.

var PORT = 9200;
var HANDLE = '/SpaceX.API.Device.Device/Handle';
var TIMEOUT_MS = 8000;

// The part of the dish's schema this codec reads, with the field numbers the
// community has recorded from dishes (ewilken/starlink-rs, which took them
// from a dish's gRPC reflection). Only fields whose number and type are
// recorded there are listed: decoding with a wrong wire type for a field
// fails the whole answer, while a field left out is only skipped.
// proto:begin
var PROTO = {
  'spacex/api/common/status/status.proto': [
    'syntax = "proto3";',
    'package SpaceX.API.Status;',
    'message Status { int32 code = 1; string message = 2; }'
  ].join('\n'),
  'spacex/api/device/device.proto': [
    'syntax = "proto3";',
    'package SpaceX.API.Device;',
    'import "spacex/api/common/status/status.proto";',
    'message Request {',
    '  uint64 id = 1; string target_id = 13; uint64 epoch_id = 14;',
    '  oneof request {',
    '    RebootRequest reboot = 1001; GetStatusRequest get_status = 1004;',
    '    GetDeviceInfoRequest get_device_info = 1008; DishStowRequest dish_stow = 2002;',
    '  }',
    '}',
    'message Response {',
    '  uint64 id = 1; SpaceX.API.Status.Status status = 2; uint64 api_version = 3;',
    '  oneof response {',
    '    RebootResponse reboot = 1001; DishStowResponse dish_stow = 2002;',
    '    DishGetStatusResponse dish_get_status = 2004;',
    '  }',
    '}',
    'message RebootRequest {} message RebootResponse {}',
    'message GetStatusRequest {} message GetDeviceInfoRequest {}',
    'message DishStowRequest { bool unstow = 1; } message DishStowResponse {}',
    'message DeviceInfo { string id = 1; string hardware_version = 2; string software_version = 3;',
    '  string country_code = 4; int32 utc_offset_s = 5; }',
    'message DeviceState { uint64 uptime_s = 1; }',
    'enum DishState { UNKNOWN = 0; CONNECTED = 1; SEARCHING = 2; BOOTING = 3; }',
    'message DishAlerts { bool motors_stuck = 1; bool thermal_shutdown = 2; bool thermal_throttle = 3;',
    '  bool unexpected_location = 4; bool mast_not_near_vertical = 5; bool slow_ethernet_speeds = 6; }',
    'message DishObstructionStats { float fraction_obstructed = 1; float valid_s = 4;',
    '  bool currently_obstructed = 5; float last_24h_obstructed_s = 1006; }',
    'message DishGetStatusResponse {',
    '  DeviceInfo device_info = 1; DeviceState device_state = 2;',
    '  float snr = 1001; float seconds_to_first_nonempty_slot = 1002; float pop_ping_drop_rate = 1003;',
    '  DishObstructionStats obstruction_stats = 1004; DishAlerts alerts = 1005; DishState state = 1006;',
    '  float downlink_throughput_bps = 1007; float uplink_throughput_bps = 1008;',
    '  float pop_ping_latency_ms = 1009; bool stow_requested = 1010;',
    '}'
  ].join('\n')
};
// proto:end

var ALERTS = {
  motorsStuck: 'Motors stuck', thermalShutdown: 'Thermal shutdown', thermalThrottle: 'Thermal throttle',
  unexpectedLocation: 'Unexpected location', mastNotNearVertical: 'Mast not vertical',
  slowEthernetSpeeds: 'Slow Ethernet'
};
var STATES = {CONNECTED: 'Connected', SEARCHING: 'Searching', BOOTING: 'Booting', UNKNOWN: 'Unknown'};

function failed(error, reason) {
  return {data: {status: 'failed', error: error, reason: reason || 'error'}};
}

// One Handle call: the request's oneof member and its message.
function call(member, message, label) {
  var request = {};
  request[member] = message || {};
  return {op: 'ip.grpc', port: PORT, path: HANDLE, label: label || member, timeout_ms: TIMEOUT_MS,
          message_b64: pulzr.base64.encode(pulzr.pb.encode(PROTO, 'SpaceX.API.Device.Request', request))};
}

// The Response a call answered, or a string saying why there is none.
function answer(r) {
  if (!r) return 'no answer';
  if (!r.ok) {
    if (/^(refused )?unknown/.test(r.error || '')) return "this gateway's PulzrOS cannot make gRPC calls yet: update it";
    return r.grpc_message || r.error || ('gRPC status ' + r.grpc_status);
  }
  var m = (r.messages_b64 || [])[0];
  if (!m) return 'the dish answered nothing';
  try {
    var res = pulzr.pb.decode(PROTO, 'SpaceX.API.Device.Response', pulzr.base64.decode(m));
  } catch (e) {
    return 'the answer is not a dish Response: ' + e.message;
  }
  if (res.status && res.status.code) return 'the dish refused it: ' + (res.status.message || 'code ' + res.status.code);
  return res;
}

function pct(x) {
  return typeof x === 'number' ? Math.round(x * 1000) / 10 : 0;
}

function mbps(x) {
  return typeof x === 'number' ? Math.round(x / 1e4) / 100 : 0;
}

// What its gateway's Backhaul shows (device.json facts). The JSON mapping
// leaves out fields at their default, so absent is zero, false or empty.
function state(s) {
  var info = s.deviceInfo || {}, obs = s.obstructionStats || {}, alerts = s.alerts || {};
  var on = [];
  for (var k in ALERTS) if (alerts[k]) on.push(ALERTS[k]);
  return {
    state: STATES[s.state || 'UNKNOWN'] || s.state,
    alerts: on.length ? on.join(', ') : 'None',
    obstructed: pct(obs.fractionObstructed),
    obstructed_now: !!obs.currentlyObstructed,
    latency_ms: typeof s.popPingLatencyMs === 'number' ? Math.round(s.popPingLatencyMs) : null,
    drop: pct(s.popPingDropRate),
    down_mbps: mbps(s.downlinkThroughputBps),
    up_mbps: mbps(s.uplinkThroughputBps),
    stowed: !!s.stowRequested,
    uptime_h: Math.round(Number((s.deviceState || {}).uptimeS || 0) / 360) / 10,
    software: info.softwareVersion || null,
    hardware: info.hardwareVersion || null,
    id: info.id || null
  };
}

// Status: one get_status call, read into the accessory's state.
function status(ip) {
  var r = ip.results || [];
  if (!r.length) return {data: {status: 'pending', intents: [call('getStatus')]}};
  var res = answer(r[0]);
  if (typeof res === 'string') return failed(res);
  if (!res.dishGetStatus) return failed('the dish answered without a status');
  var now = state(res.dishGetStatus);
  return {data: {status: 'done', data: now, state: now}};
}

// A command the dish acts on, then a fresh status: reboot, stow, unstow. A
// reboot's status call usually finds it gone; that is still a done reboot.
function act(member, message, done) {
  return function (ip) {
    var r = ip.results || [];
    if (!r.length) return {data: {status: 'pending', intents: [call(member, message)]}};
    var res = answer(r[0]);
    if (typeof res === 'string') return failed(res);
    if (member === 'reboot') return {data: {status: 'done', data: {done: done}}};
    if (r.length < 2) return {data: {status: 'pending', intents: [call('getStatus', null, 'status')]}};
    var after = answer(r[1]);
    if (typeof after === 'string' || !after.dishGetStatus) return {data: {status: 'done', data: {done: done}}};
    var now = state(after.dishGetStatus);
    return {data: {status: 'done', data: {done: done, state: now}, state: now}};
  };
}

// Pulzr Net asks this of a wired uplink whose router has SpaceX's MAC
// prefix, at 192.168.100.1, before it offers the dish: it is one if it
// answers get_status with a dish's status.
function identify(ip) {
  var r = ip.results || [];
  if (!r.length) return {data: {status: 'pending', intents: [call('getStatus', null, 'identify')]}};
  var res = answer(r[0]);
  return {data: {status: 'done', data: {match: typeof res !== 'string' && !!res.dishGetStatus}}};
}

var COMMANDS = {
  'pulzr.identify': identify,
  status: status,
  reboot: act('reboot', {}, 'Rebooting: back in a few minutes'),
  stow: act('dishStow', {}, 'Stowing'),
  unstow: act('dishStow', {unstow: true}, 'Unstowing')
};

function encodeDownlink(input) {
  var ip = input.ip || {};
  var run = COMMANDS[ip.command];
  if (!run) return failed('this type takes ' + Object.keys(COMMANDS).join(', '), 'unknown');
  return run(ip);
}

function decodeUplink() {
  return {data: {}};
}
