# pulzr-starlink

> **Untested.** Nobody has run this against a real dish yet. It was written
> from the community's record of the dish's local API and tested against a
> mock (`mock/dish.py`). If you have a Starlink dish behind a Pulzr gateway,
> please try it and [open an issue](../../issues/new) with what happened,
> even if it works.

A Starlink dish as a [Pulzr](https://pulzr.net) gateway accessory: the dish
that feeds a gateway's wired uplink, shown on that gateway's **Backhaul**
page and driven from there. This project is not made, endorsed or supported by
SpaceX; Starlink is SpaceX's trademark, named here only to say what the codec
works with.

## What it does

| | |
|---|---|
| Found | Pulzr offers it on a gateway whose wired uplink's router has SpaceX's MAC prefix (`00:26:12`, IEEE MA-L), once `pulzr.identify` gets a dish's status from `192.168.100.1:9200`. A person attaches it; nothing is attached on its own |
| Status | State (connected, searching, booting), alerts (motors stuck, thermal throttle or shutdown, unexpected location, mast not vertical, slow Ethernet), obstruction (%, and now), latency, ping drop, download and upload, stowed, uptime, software version |
| Commands | **Status**, **Reboot** (confirmed: the gateway loses this uplink for a few minutes), **Stow** (confirmed, owners), **Unstow** (owners) |
| Talks to | Only the dish, at `192.168.100.1:9200`: unauthenticated gRPC, `SpaceX.API.Device.Device/Handle`, through the gateway (`ip.grpc`). Nothing leaves for any cloud |

It needs a gateway on PulzrOS 0.7.44 or later (`ip.grpc`) and Pulzr's codec
runtime 0.2.1 or later (`pulzr.pb`). An older gateway answers **Status** with
a request to update it.

## Wiring

The dish's API answers on the network it feeds, so the gateway reaches it
through its WAN port either way:

- **Bypass mode** (the Starlink router's, or a dish with a PoE injector and no
  router): the gateway's WAN is the dish's network, and its router is the dish.
- **Behind a Starlink router**: the router's LAN is the gateway's WAN, and the
  router passes `192.168.100.1` on to the dish. It is only offered when the
  router's MAC has SpaceX's prefix; one made with another maker's MAC prefix
  is not found yet. Open an issue with its prefix (the first three bytes,
  never the whole MAC).

## What is not in it yet

| | Why |
|---|---|
| Outage cause and history, GPS | Their field numbers are not in the record this codec checks against. A wrong wire type would break every status, so they wait for someone with a dish to confirm them |
| Obstruction map | About 60 KB of floats per answer, past a gateway request's 48 KB |
| Readings over time | An accessory keeps a state, not readings (Pulzr's design). The Backhaul card shows the latest status |
| Config (snow melt, sleep schedule) | Newer firmware than the record: same reason as outage |

## The schema

`decoder.js` carries only the part of the dish's protobuf schema it reads,
with the field numbers the community has recorded from dishes' gRPC
reflection ([ewilken/starlink-rs](https://github.com/ewilken/starlink-rs),
`proto/spacex/api/device`). It is written here from those numbers, not copied.
A field the dish sends that the schema lacks is skipped. Pulzr's codec runtime
encodes and decodes it (`pulzr.pb`), so the codec holds no protobuf code.

## Testing

```sh
pulzr-codec test .                       # tests.json, the answers the mock recorded
pip install -r mock/requirements.txt
python mock/dish.py serve --port 9200    # a dish for a bench gateway's WAN side
python mock/dish.py vectors              # the answers tests.json replays
```

The mock reads the schema from `decoder.js` (between `proto:begin` and
`proto:end`), so the two cannot drift apart. It proves the codec and the
gateway's `ip.grpc` work together. It cannot prove the schema matches a real
dish. Only a dish can.

## License

Apache-2.0.
