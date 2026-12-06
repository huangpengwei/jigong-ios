import UIKit
import WebKit

final class ViewController: UIViewController, WKScriptMessageHandler, WKUIDelegate {
    private var webView: WKWebView!
    private var server: LocalServer?
    var orientationMask: UIInterfaceOrientationMask = .all

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { orientationMask }
    override var shouldAutorotate: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .white
        guard let www = Bundle.main.url(forResource: "www", withExtension: nil) else { return }
        let srv = LocalServer(docroot: www)
        server = srv
        srv.onReady = { [weak self] port in
            DispatchQueue.main.async { self?.loadApp(port: port) }
        }
        srv.start()
    }

    private func loadApp(port: Int) {
        let code = (Bundle.main.infoDictionary?["CFBundleVersion"] as? String) ?? "1"
        let shim = """
        window.JigongBridge = {
          appVersionCode: function(){ return \(code); },
          setOrientation: function(m){ window.webkit.messageHandlers.jigong.postMessage({fn:'setOrientation', mode:m}); },
          printPage: function(){ window.webkit.messageHandlers.jigong.postMessage({fn:'printPage'}); },
          saveFile: function(name, b64){ window.webkit.messageHandlers.jigong.postMessage({fn:'saveFile', name:name, data:b64}); },
          downloadAndInstall: function(url){ window.webkit.messageHandlers.jigong.postMessage({fn:'downloadAndInstall', url:url}); }
        };
        """
        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "jigong")
        config.userContentController.addUserScript(
            WKUserScript(source: shim, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        let wv = WKWebView(frame: view.bounds, configuration: config)
        wv.uiDelegate = self
        wv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView = wv
        view.addSubview(wv)
        wv.load(URLRequest(url: URL(string: "http://127.0.0.1:\(port)/")!))
    }

    // MARK: - window.open -> same web view

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            webView.load(URLRequest(url: url))
        }
        return nil
    }

    // MARK: - native bridge

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let fn = body["fn"] as? String else { return }
        switch fn {
        case "setOrientation":
            setOrientation(body["mode"] as? String ?? "auto")
        case "printPage":
            printPage()
        case "saveFile":
            if let name = body["name"] as? String, let b64 = body["data"] as? String {
                saveFile(name: name, base64: b64)
            }
        case "downloadAndInstall":
            let alert = UIAlertController(
                title: "有新版本",
                message: "请联系管理员获取新的 iOS 安装包，签名后重新安装即可更新。",
                preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "知道了", style: .default))
            present(alert, animated: true)
        default:
            break
        }
    }

    private func setOrientation(_ mode: String) {
        orientationMask = (mode == "landscape") ? .landscape : .all
        if #available(iOS 16.0, *) {
            setNeedsUpdateOfSupportedInterfaceOrientations()
            let prefs = UIWindowScene.GeometryPreferences.iOS(interfaceOrientations: orientationMask)
            view.window?.windowScene?.requestGeometryUpdate(prefs) { _ in }
        } else {
            UIViewController.attemptRotationToDeviceOrientation()
        }
    }

    private func printPage() {
        let info = UIPrintInfo(dictionary: nil)
        info.outputType = .general
        info.jobName = "记工单据"
        let pc = UIPrintInteractionController.shared
        pc.printInfo = info
        pc.printFormatter = webView.viewPrintFormatter()
        pc.present(animated: true, completionHandler: nil)
    }

    private func saveFile(name: String, base64: String) {
        guard let data = Data(base64Encoded: base64) else { return }
        let safeName = name.isEmpty ? "jigong-export" : name
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(safeName)
        do {
            try data.write(to: url)
            let share = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            share.popoverPresentationController?.sourceView = view
            present(share, animated: true)
        } catch {
            // ignore: export is best-effort on iOS
        }
    }
}
