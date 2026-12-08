FROM node:22-bookworm

WORKDIR /app
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

# 国内构建加速：Debian / npm / Playwright 走镜像，避免 Docker 构建长时间卡住
RUN sed -i 's|deb.debian.org|mirrors.aliyun.com|g; s|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources \
  || sed -i 's|deb.debian.org|mirrors.aliyun.com|g; s|security.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list

COPY package.json package-lock.json ./
RUN apt-get update && apt-get install -y --no-install-recommends zip unzip \
  && rm -rf /var/lib/apt/lists/*
RUN npm config set registry https://registry.npmmirror.com \
  && npm ci
ENV PLAYWRIGHT_DOWNLOAD_HOST=https://npmmirror.com/mirrors/playwright
RUN npx playwright install --with-deps chromium

COPY . .
RUN npm run build && npm run build:capacitor

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3001
ENV DATA_DIR=/data
RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 3001

CMD ["node", "server/index.js"]
