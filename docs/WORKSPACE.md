# Workspace review and drafts

[pico home](../README.md) · [Guides](README.md) · [Sessions](SESSIONS.md) · [Screenshots](GALLERY.md)

## Follow a file link

Click a highlighted path in Chat to open a preview. For example, `src/app.ts:42` opens line 42 in the session workspace. `/workspace/src/app.ts#L42` works too. For a linked folder, use its path from **Access**. Pico checks current access each time you open a link. Closing the preview returns you to the conversation. Pi can stay stopped.

Pico checks the current files, even for an old conversation. If a file was deleted, moved or never shared, its name stays as text. Patterns such as `shots/*.png` also stay as text. Opening a chat leaves the saved transcript unchanged.

In a Markdown preview, relative links start in the document’s own folder. For example, a link to `notes.md` in `docs/guide.md` opens `docs/notes.md`. This also works inside a shared folder. In **Reported edits**, pico uses the literal filename from the tool, so `landing%20page.md` and `landing page.md` open different files.

- Click `/workspace`, a subfolder or a shared folder to browse it in **Files**. [Group workspaces](COLLABORATION.md#shared-group-workspace) appear at `/shared` for members with access.
- Open a PNG, JPEG, GIF or WebP file up to 16 MiB. Click the preview to zoom and pan. Press **Esc** to return.
- Search text or preview Markdown. Select lines and choose **Quote to draft** to add the source and an editable excerpt to your message. You can also quote from chat.
- Choose **Open in Files → Edit file** to edit a complete UTF-8 text file up to 512 KiB in a writable folder. Single-file grants, read-only folders and truncated previews allow viewing only.
- At high zoom, the preview can take over the file list. Close the preview to browse again.

## Return to an edit

You can switch files, close a preview or visit another session while editing. Return to the session and choose **Files → Unsaved** or reopen the same file. Unsaved file edits live in this window’s memory. **Save file** before quitting or reloading the window.

**Refresh** rereads the file and keeps any unsaved text. If someone changed the file on disk, pico blocks the save. Use **Save draft as…** to keep your version in a separate file. **Download disk copy…** saves the version currently on disk. **Discard and reload** asks for confirmation before replacing your draft. Saving preserves read, write and execute permissions and keeps existing line endings.

## Understand what changed

**Reported edits** under an answer lists successful `edit` and `write` calls. Open a path to inspect the file as it exists now. Commands, other agents and external editors can also change files. Changing your conversation branch leaves those files in place. Fork and Clone copy the current workspace and attachments. On the same computer, approved folders still point to the originals and host approval can carry over. A write to a linked project affects the original. Check **Access** in the copy before starting it.

**Files** can show the current Git branch and differences between tracked files and the index. This local check reads ordinary Git checkouts with a compatible index. It skips untracked files and changes already staged for commit. Large or unsupported checkouts can give partial results. Use your Git client for the full picture.

If another session can write to the same checkout, coordinate edits or use separate copies.

## Review a prompt

Open **Draft and attachments** in the composer to edit your text and remove references, excerpts or images individually. Removing a reference leaves the file in the workspace.

If a send fails while you are away, return to that session to review the restored text and images alongside anything you typed in the meantime. Pico waits for you to send again.

**Stash draft** sets the text aside in this session. **Restore** appends it to any current text. Images stay with the current draft. Keep up to ten text stashes per session.

By default, stashes disappear when you quit. **Settings → Sessions → Keep text stashes after closing** saves them as plain text in the profile. They can travel with profile copies and backups. Turning the setting off removes the saved stash files from this installation.

Pasting more than 2,000 characters or a possible credential opens a local preview. Edit the paste before inserting it. Pico warns before sending likely credentials and blocks stashing flagged text. Detection can miss secrets. Check your draft before sending or saving it.

## Appearance and commands

Press **Ctrl+Alt+A** to choose a theme or open **Settings → Appearance**. Select the light and dark halves independently. **System** switches between them with your desktop. **Use Pico** returns to the orange theme and its background shade controls.

- Duplicate a theme or choose **Create theme** to set the background and accent in both modes. Keep the light background pale and the dark background deep for text contrast.
- **Export JSON** saves your selected color pair to a file or the clipboard. **Import JSON** previews a palette before you save it. Pico also recognizes basic background and accent colors in compatible light or dark T3 Code and VS Code JSON or JSONC palettes. Syntax highlighting and other editor settings stay separate.
- Expand **Fonts, motion and math** to choose installed fonts for the interface, chat, code and terminal, adjust motion or switch math rendering on and off.

Use **Ctrl+Shift+P** or the command button above the session list to search actions and see their current keys. Customize app shortcuts in **Settings → Shortcuts**. See the [default shortcuts](SESSIONS.md#keyboard-shortcuts).
