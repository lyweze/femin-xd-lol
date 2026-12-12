FROM golang:1.26-bookworm AS build
WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 go build -o /out/femin ./main.go

FROM migrate/migrate:v4.18.3 AS migrator

FROM debian:bookworm-slim AS release
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*

COPY --from=migrator /usr/local/bin/migrate /bin/migrate
COPY build/app/migrations /migrations
COPY --from=build /out/femin /app/femin

WORKDIR /app

CMD ["/app/femin", "serve"]
