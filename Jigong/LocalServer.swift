import Foundation
import Network

/// Minimal local HTTP server bound to 127.0.0.1.
/// - Serves the bundled web client (www/) as static files, same-origin.
/// - Proxies /api/* to the real server, so the client behaves exactly like
///   the same-origin web deployment (and 127.0.0.1 is a secure context,
///   so WebCrypto / encrypted login channel works).
final class LocalServer {
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "jigong.localserver", attributes: .concurrent)
    private let docroot: URL
    private let proxyBase = "http://47.104.15.72"
    var onReady: ((Int) -> Void)?

    init(docroot: URL) { self.docroot = docroot }

    func start() {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = NWEndpoint.hostPort(host: "127.0.0.1", port: .any)
        listener = try? NWListener(using: params)
        listener?.stateUpdateHandler = { [weak self] state in
            if case .ready = state, let port = self?.listener?.port {
                self?.onReady?(Int(port.rawValue))
            }
        }
        listener?.newConnectionHandler = { [weak self] conn in
            self?.handle(conn)
        }
        listener?.start(queue: queue)
    }

    // MARK: - request reading

    private struct Request {
        var method: String
        var path: String
        var headers: [String: String]
        var body: Data
    }

    private func handle(_ conn: NWConnection) {
        conn.start(queue: queue)
        receive(conn, buffer: Data())
    }

    private func receive(_ conn: NWConnection, buffer: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self = self else { return }
            var buf = buffer
            if let data = data { buf.append(data) }
            if let req = self.tryParse(buf) {
                self.respond(conn, request: req)
            } else if error == nil && !isComplete {
                self.receive(conn, buffer: buf)
            } else {
                conn.cancel()
            }
        }
    }

    private func tryParse(_ buf: Data) -> Request? {
        let sep = Data([13, 10, 13, 10])
        guard let range = buf.range(of: sep) else { return nil }
        let headerData = buf.subdata(in: 0..<range.lowerBound)
        guard let headerText = String(data: headerData, encoding: .utf8) else { return nil }
        var lines = headerText.components(separatedBy: "\r\n")
        let first = lines.removeFirst().split(separator: " ")
        guard first.count >= 2 else { return nil }
        var headers: [String: String] = [:]
        for line in lines {
            guard let idx = line.firstIndex(of: ":") else { continue }
            let k = line[..<idx].trimmingCharacters(in: .whitespaces).lowercased()
            let v = line[line.index(after: idx)...].trimmingCharacters(in: .whitespaces)
            headers[k] = v
        }
        let contentLength = Int(headers["content-length"] ?? "0") ?? 0
        let bodyStart = range.upperBound
        guard buf.count - bodyStart >= contentLength else { return nil }
        let body = contentLength > 0 ? buf.subdata(in: bodyStart..<(bodyStart + contentLength)) : Data()
        return Request(method: String(first[0]), path: String(first[1]), headers: headers, body: body)
    }

    // MARK: - responses

    private func respond(_ conn: NWConnection, request req: Request) {
        if req.path == "/api" || req.path.hasPrefix("/api/") {
            proxy(conn, request: req)
        } else {
            serveStatic(conn, path: req.path)
        }
    }

    private func send(_ conn: NWConnection, status: Int, contentType: String?, body: Data) {
        let reason = HTTPURLResponse.localizedString(forStatusCode: status)
        var head = "HTTP/1.1 \(status) \(reason)\r\n"
        if let ct = contentType { head += "Content-Type: \(ct)\r\n" }
        head += "Content-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        var payload = Data(head.utf8)
        payload.append(body)
        conn.send(content: payload, completion: .contentProcessed { _ in conn.cancel() })
    }

    private func serveStatic(_ conn: NWConnection, path rawPath: String) {
        var path = rawPath
        if let q = path.firstIndex(of: "?") { path = String(path[..<q]) }
        path = path.removingPercentEncoding ?? path
        if path == "/" || path.isEmpty { path = "/index.html" }
        let fileURL = docroot.appendingPathComponent(String(path.drop(while: { $0 == "/" })))
        let rootPath = docroot.standardizedFileURL.path
        guard fileURL.standardizedFileURL.path.hasPrefix(rootPath),
              let data = try? Data(contentsOf: fileURL) else {
            send(conn, status: 404, contentType: "text/plain; charset=utf-8", body: Data("not found".utf8))
            return
        }
        send(conn, status: 200, contentType: mime(for: fileURL.pathExtension), body: data)
    }

    private func mime(for ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "js": return "text/javascript; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "webmanifest": return "application/manifest+json; charset=utf-8"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "svg": return "image/svg+xml"
        case "ico": return "image/x-icon"
        default: return "application/octet-stream"
        }
    }

    private func proxy(_ conn: NWConnection, request req: Request) {
        guard let url = URL(string: proxyBase + req.path) else {
            send(conn, status: 502, contentType: "text/plain; charset=utf-8", body: Data("bad gateway".utf8))
            return
        }
        var r = URLRequest(url: url)
        r.httpMethod = req.method
        for (k, v) in req.headers where !["host", "connection", "content-length"].contains(k) {
            r.setValue(v, forHTTPHeaderField: k)
        }
        if !req.body.isEmpty { r.httpBody = req.body }
        URLSession.shared.dataTask(with: r) { [weak self] data, resp, _ in
            guard let self = self else { return }
            let http = resp as? HTTPURLResponse
            let body = data ?? Data()
            self.send(conn,
                      status: http?.statusCode ?? 502,
                      contentType: http?.allHeaderFields["Content-Type"] as? String,
                      body: body)
        }.resume()
    }
}
