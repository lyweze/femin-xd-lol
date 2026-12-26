FROM node:24-bookworm-slim AS build
WORKDIR /web
COPY package*.json ./
RUN npm ci
COPY . .
ARG VITE_GRAFANA_URL
RUN VITE_BASE=/ VITE_USE_MOCK_ADMIN=false npm run build

FROM nginx:alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /web/dist /usr/share/nginx/html
