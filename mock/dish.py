"""A mock Starlink dish: SpaceX.API.Device.Device/Handle over h2c, answering
get_status, reboot and dish_stow from the schema decoder.js carries (read from
between its proto:begin and proto:end), so the mock and the codec cannot
disagree about field numbers. It proves the codec and the gateway's ip.grpc
work together; it cannot prove the schema matches a real dish.

  pip install -r mock/requirements.txt
  python mock/dish.py serve [--host 0.0.0.0] [--port 9200] [--obstructed] [--alert motors_stuck]
  python mock/dish.py vectors      # the answers tests.json replays, base64

On a bench gateway: give a host 192.168.100.1 on the gateway's WAN side and
run `serve` there.
"""
import argparse
import base64
import json
import os
import re
import sys
import tempfile
from concurrent import futures

import grpc
from google.protobuf import descriptor_pb2, descriptor_pool, message_factory
from grpc_tools import protoc

HERE = os.path.dirname(os.path.abspath(__file__))
HANDLE = '/SpaceX.API.Device.Device/Handle'


def schema():
    """decoder.js's PROTO, as {file name: source}."""
    src = open(os.path.join(HERE, '..', 'decoder.js')).read()
    block = re.search(r'// proto:begin\n(.*?)// proto:end', src, re.S).group(1)
    files = {}
    for name, body in re.findall(r"'([^']+\.proto)': \[(.*?)\]\.join", block, re.S):
        files[name] = '\n'.join(re.findall(r"'([^'\\]*)'", body))
    return files


def classes():
    with tempfile.TemporaryDirectory() as d:
        for name, text in schema().items():
            os.makedirs(os.path.join(d, os.path.dirname(name)), exist_ok=True)
            open(os.path.join(d, name), 'w').write(text)
        out = os.path.join(d, 'set.pb')
        if protoc.main(['protoc', f'-I{d}', '--include_imports', f'--descriptor_set_out={out}',
                        *schema().keys()]) != 0:
            sys.exit('protoc failed on decoder.js PROTO')
        fds = descriptor_pb2.FileDescriptorSet.FromString(open(out, 'rb').read())
    pool = descriptor_pool.DescriptorPool()
    for f in fds.file:
        pool.Add(f)
    get = lambda n: message_factory.GetMessageClass(pool.FindMessageTypeByName(n))
    return get('SpaceX.API.Device.Request'), get('SpaceX.API.Device.Response')


Request, Response = classes()


class Dish:
    def __init__(self, obstructed=False, alerts=()):
        self.stowed = False
        self.obstructed = obstructed
        self.alerts = set(alerts)

    def handle(self, req):
        res = Response(id=req.id, api_version=25)
        which = req.WhichOneof('request')
        if which == 'get_status':
            s = res.dish_get_status
            s.device_info.id = 'ut01000000-00000000-00mock01'
            s.device_info.hardware_version = 'rev3_proto2'
            s.device_info.software_version = 'mock-1.0.0'
            s.device_info.country_code = 'US'
            s.device_state.uptime_s = 93600
            s.state = 1  # CONNECTED
            s.pop_ping_drop_rate = 0.004
            s.pop_ping_latency_ms = 38.6
            s.downlink_throughput_bps = 152_340_000
            s.uplink_throughput_bps = 12_120_000
            s.stow_requested = self.stowed
            s.obstruction_stats.fraction_obstructed = 0.125 if self.obstructed else 0.0021
            s.obstruction_stats.currently_obstructed = self.obstructed
            s.obstruction_stats.valid_s = 43200
            for a in self.alerts:
                setattr(s.alerts, a, True)
        elif which == 'reboot':
            res.reboot.SetInParent()
        elif which == 'dish_stow':
            self.stowed = not req.dish_stow.unstow
            res.dish_stow.SetInParent()
        else:
            res.status.code = 12
            res.status.message = f'unimplemented: {which}'
        return res


def serve(host, port, dish):
    handler = grpc.method_handlers_generic_handler('SpaceX.API.Device.Device', {
        'Handle': grpc.unary_unary_rpc_method_handler(
            lambda req, ctx: dish.handle(req),
            request_deserializer=Request.FromString,
            response_serializer=Response.SerializeToString),
    })
    server = grpc.server(futures.ThreadPoolExecutor(max_workers=4))
    server.add_generic_rpc_handlers((handler,))
    server.add_insecure_port(f'{host}:{port}')
    server.start()
    print(f'mock dish answering {HANDLE} on {host}:{port}', flush=True)
    server.wait_for_termination()


def vectors():
    b64 = lambda m: base64.b64encode(m.SerializeToString()).decode()
    ok = lambda r: {'ok': True, 'http_status': 200, 'grpc_status': 0, 'grpc_message': '', 'messages_b64': [b64(r)]}
    out = {}
    for name, dish in (('status', Dish()), ('obstructed', Dish(True, ('motors_stuck', 'thermal_throttle')))):
        out[name] = ok(dish.handle(Request(get_status={})))
    d = Dish()
    out['stow'] = ok(d.handle(Request(dish_stow={})))
    out['stowed_status'] = ok(d.handle(Request(get_status={})))
    out['reboot'] = ok(d.handle(Request(reboot={})))
    refused = Response(id=0)
    refused.status.code, refused.status.message = 7, 'permission denied'
    out['refused'] = ok(refused)
    out['requests'] = {k: b64(Request(**{k: v})) for k, v in
                       (('get_status', {}), ('reboot', {}), ('dish_stow', {}))}
    out['requests']['unstow'] = b64(Request(dish_stow={'unstow': True}))
    print(json.dumps(out, indent=2))


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('serve')
    s.add_argument('--host', default='0.0.0.0')
    s.add_argument('--port', type=int, default=9200)
    s.add_argument('--obstructed', action='store_true')
    s.add_argument('--alert', action='append', default=[])
    sub.add_parser('vectors')
    a = p.parse_args()
    if a.cmd == 'serve':
        serve(a.host, a.port, Dish(a.obstructed, a.alert))
    else:
        vectors()
