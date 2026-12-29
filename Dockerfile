FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY server.mjs home-layout.mjs discovery.mjs controls.mjs petkit.mjs petkit-live.mjs petkit-album.mjs roborock.mjs washer-history.mjs xiaomi.mjs xiaomi-plug-usage.mjs neakasa.mjs voice.mjs voice-deepseek.mjs voice-learning.mjs voice-actions.mjs voice-dialog.mjs voice-feed.mjs voice-guide.mjs voice-mi.mjs voice-pets.mjs voice-rock.mjs ./
COPY haos-entrypoint.mjs voice-component-retire.mjs battery-alerts.mjs alert-email.mjs ntfy-email.mjs device-tasks.mjs ./
COPY petkit-auto-highlights.mjs ./
COPY scripts/home-scene/plan.mjs ./scripts/home-scene/
COPY scripts/check-android-update.mjs ./scripts/
COPY public/ ./public/
COPY release/ ./release/
ENV DATA_DIR=/data/nesthub HUB_HOST=0.0.0.0 NEST_HA_APP=1
EXPOSE 8787
CMD ["node", "haos-entrypoint.mjs"]
