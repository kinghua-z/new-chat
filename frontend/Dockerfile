# ---- agent-runtime：构建单文件产物 dist/agent-runtime.mjs ----
FROM node:22-alpine AS agent-runtime
WORKDIR /runtime
COPY agent-runtime/package.json agent-runtime/package-lock.json ./
RUN npm ci || npm install
COPY agent-runtime/ ./
RUN npm run build:single

# ---- frontend：构建 vite 产物，并把 agent-runtime.mjs 放进 public ----
FROM node:22-alpine AS frontend
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci || npm install
COPY frontend/ ./
COPY --from=agent-runtime /runtime/dist/agent-runtime.mjs ./public/agent-runtime.mjs
RUN npm run build

# ---- 产物阶段：用 nginx 托管静态文件 ----
FROM nginx:alpine
COPY --from=frontend /app/dist /usr/share/nginx/html
EXPOSE 80
