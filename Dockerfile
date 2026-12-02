FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY server.mjs discovery.mjs controls.mjs petkit.mjs petkit-album.mjs roborock.mjs washer-history.mjs xiaomi.mjs neakasa.mjs ./
COPY haos-entrypoint.mjs voice-component-install.mjs ./
COPY ha/custom_components/nesthub_voice/__init__.py ha/custom_components/nesthub_voice/client.py ha/custom_components/nesthub_voice/config_flow.py ha/custom_components/nesthub_voice/const.py ha/custom_components/nesthub_voice/conversation.py ha/custom_components/nesthub_voice/manifest.json ha/custom_components/nesthub_voice/strings.json ./voice-component/
COPY ha/custom_components/nesthub_voice/translations/en.json ha/custom_components/nesthub_voice/translations/zh-Hans.json ./voice-component/translations/
COPY public/ ./public/
COPY release/ ./release/
ENV DATA_DIR=/data/nesthub HUB_HOST=0.0.0.0 NEST_HA_APP=1
EXPOSE 8787
CMD ["node", "haos-entrypoint.mjs"]
