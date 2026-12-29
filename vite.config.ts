import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function resolveBuildInfo() {
  let version = '0.0.0';
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
      version?: string;
    };
    if (pkg.version) version = pkg.version;
  } catch {
    // ignore
  }

  let commit = (process.env.GITHUB_SHA ?? '').trim().slice(0, 7);
  if (!commit) {
    try {
      commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      commit = 'dev';
    }
  }

  const builtAt = new Date().toISOString();
  const build = `${version}+${commit}`;
  return { app: 'kouling', version, commit, build, builtAt };
}

function appBuildMetadataPlugin(): Plugin {
  const info = resolveBuildInfo();
  return {
    name: 'kouling-app-build-metadata',
    transformIndexHtml(html) {
      return html.replace(/__APP_BUILD__/g, info.build);
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: `${JSON.stringify(info, null, 2)}\n`,
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), appBuildMetadataPlugin()],
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:8787',
        ws: true,
        changeOrigin: true,
      },
    },
  },
});
