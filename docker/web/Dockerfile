FROM node:22-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Vite inlines these at build time. The browser calls the published proxy port.
ARG VITE_SUPABASE_MODE=local
ARG VITE_SUPABASE_URL=http://localhost:60011
ARG VITE_SUPABASE_URL_LOCAL=http://localhost:60011
ARG VITE_SUPABASE_ANON_KEY
ARG VITE_SUPABASE_ANON_KEY_LOCAL
ENV VITE_SUPABASE_MODE=$VITE_SUPABASE_MODE \
    VITE_SUPABASE_URL=$VITE_SUPABASE_URL \
    VITE_SUPABASE_URL_LOCAL=$VITE_SUPABASE_URL_LOCAL \
    VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY \
    VITE_SUPABASE_ANON_KEY_LOCAL=$VITE_SUPABASE_ANON_KEY_LOCAL

RUN npx vite build

FROM nginx:alpine

COPY docker/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 8082
