# 只跑 API 的镜像（静态资源交给 Caddy，镜像保持在 ~60MB）
# 构建上下文是打包根目录（含 site/ server/ deploy/），见 docker-compose.yml
FROM node:22-alpine

WORKDIR /app
COPY server/server.mjs server/package.json ./

RUN mkdir -p /data && chown -R node:node /data /app
USER node

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    SERVE_STATIC=0 \
    DATA_DIR=/data \
    TTL_DAYS=30

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
