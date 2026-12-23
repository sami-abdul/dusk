# The system a rig's machines run on. T3's own program is never part of it: a rig mounts that one
# file read-only when it starts. Do not push an image made from a container that ran one.
ARG BASE=node:24-bookworm-slim
FROM ${BASE}

# git: T3 reads repository details with it. python3: the t3-history reader is written in it.
# libatomic1: T3's program is linked to it.
RUN apt-get update -qq \
  && apt-get install -y -qq --no-install-recommends ca-certificates curl git iproute2 libatomic1 procps python3 >/dev/null \
  && rm -rf /var/lib/apt/lists/*

# T3's program loads these public packages from the folder it sits in.
RUN npm install --prefix /opt/t3-packages --no-audit --no-fund --ignore-scripts --loglevel=error \
    undici@8.12.4 @ff-labs/fff-node@0.11.0 ffi-rs@1.3.7

COPY machine/node-pty /opt/t3-packages/node_modules/node-pty
