FROM golang:1.26 AS compile
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY *.go schema.sql ./
COPY samples/ ./samples/
COPY web/ ./web/
COPY search/index.wasm ./search/index.wasm
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /corona . && mkdir -p /data && chown 65532:65532 /data

FROM scratch
COPY --from=compile /corona /corona
COPY --from=compile --chown=65532:65532 /data /data
COPY docs/NOTICE.txt /NOTICE.txt
USER 65532:65532
WORKDIR /data
EXPOSE 7474
ENTRYPOINT ["/corona"]
CMD ["-listen", "0.0.0.0:7474", "-data", "/data", "-proxy"]
