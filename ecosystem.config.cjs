module.exports = {
  apps: [
    {
      name: '360poc-server',
      script: 'dist/index.js',   // compiled JS — no tsx at runtime
      cwd: './server',
      interpreter: 'node',       // plain node, works on any Node version

      // Single instance — avoids cross-worker socket room issues for this POC.
      // @socket.io/cluster-adapter requires setupPrimary() in the cluster primary;
      // PM2's daemon owns that role so our app code can't call it.
      // Scale path: Redis adapter → multiple instances (Phase 2).
      instances: 1,
      exec_mode: 'fork',

      env_production: {
        NODE_ENV: 'production',
      },

      watch: false,

      // Per-worker memory limit — with 8 cores this allows up to 4 GB total.
      // WriteStream pool + Socket.IO state per worker stays well under 500 MB
      // even at 1,000+ sessions per worker.
      max_memory_restart: '500M',

      // Crash-loop guard: if the app dies within 10s of starting 5 times in a
      // row (e.g. a bad deploy, missing .env), PM2 stops retrying instead of
      // spinning forever. Without this a startup bug crash-loops indefinitely.
      min_uptime: '10s',
      max_restarts: 5,

      // Give in-flight video uploads (recording chunks, scan blobs) a chance to
      // finish flushing before PM2 sends SIGKILL on restart/reload.
      kill_timeout: 10000,

      error_file: '../logs/server-error.log',
      out_file:   '../logs/server-out.log',
      time: true,
    },
  ],
};

// Log rotation: PM2 has no per-app config key for this — it's the separate
// `pm2-logrotate` module. One-time setup on the server (not code):
//   pm2 install pm2-logrotate
//   pm2 set pm2-logrotate:max_size 20M
//   pm2 set pm2-logrotate:retain 14
