# Document Comments · 长文批注版

适合在 Obsidian 里逐段阅读、拆解小说和撰写长批注。选中文本后点 **Add comment** 即可在旁边写批注。同一篇笔记里的批注用六色循环区分，写到一半切换笔记时也会尝试保存。批注和它对应的原文范围都存进 Markdown，便于协作、版本管理和交给 AI 阅读。

这是基于 [kylemcd 的 Document Comments](https://github.com/kylemcd/obsidian-document-comments) 制作的定制版。本分支由本地源码构建，Obsidian 社区插件市场提供的是上游版。

## 从选中文字开始

1. 在桌面版 Obsidian 的实时预览、源码模式或阅读模式中选中文字。点选区旁的 **Add comment** 才会打开批注框。按钮出现时，删除、粘贴和直接打字仍操作原来的正文选区。也可用右键菜单、命令面板，或为 **Add comment** 自定义快捷键。
2. 在输入框里写文字。新批注、编辑和回复在停止输入约 500 毫秒后自动保存，离开输入框时也会处理待保存的文字。中文输入法选字期间暂停自动保存。一次连续输入会更新同一条记录。
3. 按 Enter 或点确认按钮可以立即提交并结束输入。Shift+Enter 换行。输入框为空时，自动保存不会新建记录。若需要纯高亮，可以打开 **Allow empty comments** 后手动提交空白批注。
4. 点开一张卡片即可回复。长批注可以展开，也可使用命令 **Open comments sidebar** 在侧栏查看完整讨论。在侧栏打开时，点正文中的高亮可定位对应批注。

阅读模式支持同一段落内的正文选区。代码块和表格可使用原版的编辑器命令。移动端添加新批注使用原版对话框，自动弹出批注框适用于桌面版。

## 高亮与卡片

打开 **设置 → Document Comments**。

| 设置 | 默认值 | 用途 |
| --- | --- | --- |
| **Highlight color mode** | **Cycle by comment** | 从原版黄色开始，依次循环粉、蓝、绿、紫、橙。跨段批注在整个范围内保持同色。也可选择 **Original yellow** 或 **By author**。 |
| **Underline highlighted text** | 关 | 打开后显示原版下划线。 |
| **Show comment button on selection** | 开 | 正文选区旁显示批注按钮。关闭后可继续用菜单或命令。 |
| **Show comment cards expanded** | 关 | 按需默认展开长批注。特别高的讨论仍可在侧栏中全文阅读。 |

卡片背景使用与正文高亮相配的浅色。批注正文和输入框跟随 Obsidian 的正文字体与字号。切到 **By author** 可查看和调整作者色，保存的作者配色在切换模式后仍可继续使用。

## 从源码安装

需要 Node.js 24 和 npm。运行以下命令获取定制分支、安装锁定的依赖并构建插件。

```bash
git clone --branch edy/phase-2-comment-autosave https://github.com/zoeyzhang233666/obsidian-document-comments.git
cd obsidian-document-comments
npm ci
npm run build
```

1. 在目标库中备份 `.obsidian/plugins/document-comments/` 下原有的插件文件。
2. 将构建生成的 `main.js`、仓库中的 `manifest.json` 和 `styles.css` 一起放到这个目录。保留目录里的 `data.json`，它存有当前插件设置。
3. 在 **设置 → 第三方插件** 中重新启用 **Document Comments**，或重启 Obsidian。

定制版使用原版插件 ID `document-comments`。想恢复上游版时，将相同的三个文件换回备份或上游对应版本，然后重载插件。

## 批注保存与草稿恢复

正常保存会更新当前笔记的 Markdown。若磁盘写入失败、同步期间目标批注已变更，或应用在写入前退出，可在命令面板运行 **Recover unsaved comment drafts**。恢复窗口提供还未确认写入笔记的本机草稿，可以重试保存，也能复制文本以便手动处理。恢复草稿依赖当前设备上的 Obsidian 本地存储。

插件保留上游的 Markdown 格式。原文用一对锚点标记，批注和回复记录在相同 ID 的 HTML 注释块中。

```markdown
他把钥匙放在 <!--c:k3f9-->窗台上<!--/c:k3f9-->。
<!--co:k3f9 by:reader at:2026-06-17T10:00:00.000Z status:open quote:"窗台上"
reader (2026-06-17T10:00:00.000Z): 钥匙的位置可以作为下一章的伏笔。
-->
```

为避免段首 HTML 注释改变原来的 Markdown 渲染，有些锚点前会带零宽空格。脚本和 AI 应按 ID 关联锚点与讨论块，保留已有标记。仓库附有[格式说明和检查脚本](skills/document-comments/)。

```bash
python3 skills/document-comments/scripts/validate_comments.py path/to/note.md
```

## 开发与测试

- `npm run dev` 监听源码并重新构建插件。
- `npm run build` 运行类型检查并生成生产版 `main.js`。
- `npm run check` 运行格式校验、代码检查、类型检查和完整测试。
- `npm test` 运行测试套件。

视觉优化、下划线与选区控制、自动保存各自有独立提交，便于比较和回退。

## 许可

[MIT License](LICENSE)。原版插件由 Kyle McDonald 开发。
