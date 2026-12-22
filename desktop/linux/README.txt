MvL Agents for Linux (prototype)

Needs WebKitGTK 4.1, and GStreamer's plugins for dictation:
  Arch            sudo pacman -S --needed webkit2gtk-4.1 gst-plugins-base gst-plugins-good gst-plugins-bad
  Fedora          sudo dnf install webkit2gtk4.1 gstreamer1-plugins-good gstreamer1-plugins-bad-free
  Ubuntu 26.04    sudo apt install libwebkit2gtk-4.1-0 gstreamer1.0-plugins-good gstreamer1.0-plugins-bad
  (Ubuntu 24.04 runs it, without dictation: its GStreamer is too old.)

Try it:            ./mvl-agents
Into the launcher: ./install.sh        (your own ~/.local; ./install.sh --remove undoes it)

Show or hide it:   Ctrl+Alt+Shift+A on X11. On Wayland, bind this to a key in your desktop's settings,
                   for example in Hyprland:  bind = SUPER, A, exec, ~/.local/bin/mvl-agents --toggle
Another server:    mvl-agents --server https://example.com   (signs out of the old one)
Settings:          ~/.config/nl.mvlos.agents/config.json

Blank window or a crash with an NVIDIA card? The app already turns off WebKit's DMABUF renderer when it
finds NVIDIA's driver. Try, one at a time:
  WEBKIT_DISABLE_DMABUF_RENDERER=0 ./mvl-agents       (newer WebKitGTK may be fine, and faster)
  WEBKIT_DMABUF_RENDERER_FORCE_SHM=1 ./mvl-agents
  __NV_DISABLE_EXPLICIT_SYNC=1 ./mvl-agents
  WEBKIT_DISABLE_COMPOSITING_MODE=1 ./mvl-agents
