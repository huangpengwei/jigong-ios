# 记工 iOS 壳工程（未签名 IPA 自动打包）

WKWebView 壳，与安卓 APK 用同一套网页客户端。App 内跑一个 127.0.0.1 本地
服务器：静态文件本地供给，/api 请求转发到记工服务器，因此本地镜像、
加密登录通道都和安卓版一致。

仓库只存壳工程源码。打包时 GitHub Actions（macos-14）从记工服务器拉取
当前最新版网页客户端打进包里，再用 Xcode 无签名构建，产物 `jigong.ipa`
发布在本仓库的 Release `ios-latest` 里（附 build.log）。装机前用签名工具
（AltStore / Sideloadly / 爱思助手等）以本人 Apple ID 签名即可。
