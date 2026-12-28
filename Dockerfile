FROM node:22-slim@sha256:4b150b48b4116e2a22f2c39cc27025fbf4f153e2078fd3b14d159fdb5c7279da AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY tracing/package.json tracing/
RUN npm ci
COPY src src
RUN npm run build

FROM node:22-slim@sha256:4b150b48b4116e2a22f2c39cc27025fbf4f153e2078fd3b14d159fdb5c7279da
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
# The tracing workspace adds the OpenTelemetry packages, which an npm install of the server leaves out.
COPY tracing/package.json tracing/
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/build build
USER node
CMD ["node", "build/http.js"]
