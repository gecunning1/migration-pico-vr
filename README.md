# 迁徙 · V33 WebXR

本项目包含 V33 的预构建 WebXR 资源和 Android 启动器的 Gradle 工程。Android 启动器在头显本机离线提供网页资源，并打开 PICO 浏览器。它不是 Android Spatial 原生应用，也不是 Vibe Lab 站内试玩构建。

本地构建需要 JDK 17 或受当前 Gradle 版本支持的更新版本、Android SDK 35 及 Build Tools 35.0.0。配置本机 SDK 后，在本目录运行：

```sh
./gradlew --no-daemon :app:assembleDebug :app:assembleRelease
```

调试 APK 用于侧载测试，发布 APK 默认未签名。WebXR 启动资源位于 `dist/`，Gradle 直接打包预构建内容，不在构建时调用 Node。随附 TypeScript 是项目参考源文件；当前快照不含 Web 项目 npm 锁文件，不能据此声称已验证 TypeScript 重新打包。

素材出处及许可记录见 `THIRD_PARTY_NOTICES.md`。可见性不等于为整个项目授予开源许可。
