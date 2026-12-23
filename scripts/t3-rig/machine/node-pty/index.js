// T3 loads node-pty at start for its terminals. The rig has no terminals.
exports.spawn = () => { throw new Error('The rig has no terminals.'); };
