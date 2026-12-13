# AutoItem 连接器升级

商品管理页的「导出并提交」和「图片审核」通过 Windows 本机连接器运行。安装合并版后，在实际使用的浏览器打开 `chrome://extensions` 或 `edge://extensions`，复制合并版扩展的 ID。Chrome 和 Edge 从同一路径加载同一份解压版时使用相同 ID。若使用不同路径或通过其他方式安装，请以浏览器实际显示的 ID 为准。

已有连接器时，从仓库根目录运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\autoitem\connector\install.ps1 -ExtensionId "<扩展 ID>" -RegisterOnly
```

`-RegisterOnly` 将新 ID 加入 Chrome 和 Edge 共用的本机宿主允许列表，保留旧扩展 ID、店铺配置、Python 环境、审核状态和已暂存的导出文件。使用另一 ID 的浏览器可用同一命令再登记一次。需要更新本机连接器的 Python 脚本时，可同时加上 `-UpdateHostScripts`。首次安装时去掉 `-RegisterOnly`，并用 `-AutoItemPath` 指定已有统一账号配置的 AutoItem 目录。只有从本仓库固定的 `dist` 加载时，才可省略 `-ExtensionId`。

重新加载合并版扩展并刷新商品管理页。图片审核按钮旁的状态读取可验证连接。从旧扩展切换时，完成划词、发布页快捷操作和本机连接验收后停用旧扩展，避免同一页面注入两份控件。店铺映射继续由本机 AutoItem 配置管理。连接器的导出文件和运行日志位于 `%LOCALAPPDATA%\AutoItemEdgeBridge\runs`。
