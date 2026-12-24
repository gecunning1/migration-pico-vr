# 迁徙 · V33 WebXR

## 📥 [直接下载《迁徙》Android APK（v1.0.0）](https://github.com/gecunning1/migration-pico-vr/releases/download/v1.0.0-pico-planet-test/migration-v1.0.0-pico-planet-debug.apk)

**PICO 头显安装包 · 97.9 MiB · 星球图标版**

下载后在兼容 PICO 头显上侧载安装，再从应用库打开《迁徙》。此 APK 为调试签名的 WebXR 启动版，使用 PICO 浏览器运行。

[在线体验《迁徙》](https://gecunning1.github.io/migration-pico-vr/) · [APK 发布与下载说明](https://github.com/gecunning1/migration-pico-vr/releases/tag/v1.0.0-pico-planet-test)

在支持 WebXR 的头显浏览器（如 PICO 浏览器）中打开在线体验链接，轻触进入 VR。同时扣下左右扳机开始旅程；单手按住扳机或握把拖动星球，B / Y 打开手记设置。网页首次加载需要网络。

电脑或手机浏览器可以打开网址，但本版本以 VR 模式游玩，需要兼容的头显及 WebXR 运行环境。

头显测试 APK 使用 Android 调试签名，内置离线资源并调用 PICO 浏览器。请从上面的直接下载链接安装，并在头显应用库启动「迁徙」。本仓库的源码和附件均公开。

本项目包含 V33 的预构建 WebXR 资源和 Android 启动器的 Gradle 工程。

本地构建需要 JDK 17 或受当前 Gradle 版本支持的更新版本、Android SDK 35 及 Build Tools 35.0.0。在本目录运行：

```sh
./gradlew --no-daemon :app:assembleDebug :app:assembleRelease
```

调试 APK 用于侧载测试，发布 APK 默认未签名。WebXR 启动资源位于 `dist/`，Gradle 直接打包预构建内容，不在构建时调用 Node。随附 TypeScript 是项目参考源文件；当前快照不含 Web 项目 npm 锁文件，不能据此声称已验证 TypeScript 重新打包。

GitHub Actions 将 `dist/` 发布到 GitHub Pages。游戏在仓库子路径下使用相对资源链接。

素材出处及许可记录见 [第三方素材说明](THIRD_PARTY_NOTICES.md)。可见性不等于为整个项目授予开源许可。
