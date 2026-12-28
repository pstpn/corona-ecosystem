FROM golang:1.26 AS compile
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY *.go schema.sql ./
COPY release/metadata.go release/version.properties ./release/
COPY samples/ ./samples/
COPY web/ ./web/
COPY manual/ ./manual/
COPY internal/guide/ ./internal/guide/
COPY docs/ ./docs/
COPY search/index.wasm ./search/index.wasm
RUN --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH} go build -buildvcs=false -trimpath -ldflags="-s -w" -o /corona . \
    && mkdir -p /data && chown 65532:65532 /data

FROM scratch
COPY --from=compile /corona /corona
COPY --from=compile --chown=65532:65532 /data /data
COPY docs/notice.txt /notice.txt
COPY LICENSE /LICENSE
COPY --from=compile /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
USER 65532:65532
WORKDIR /data
EXPOSE 7474
HEALTHCHECK --interval=30s --timeout=6s --start-period=5s --retries=3 CMD ["/corona", "check"]
ENTRYPOINT ["/corona"]
CMD ["-listen", "0.0.0.0:7474", "-data", "/data", "-proxy"]
