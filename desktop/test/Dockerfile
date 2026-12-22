# Builds and tries the desktop app on Arch (desktop/test/run.sh). Nothing is installed on the host.
FROM archlinux:latest
RUN pacman -Syu --noconfirm --needed base-devel rustup webkit2gtk-4.1 librsvg xdg-utils desktop-file-utils \
  gst-plugins-base gst-plugins-good gst-plugins-bad gst-libav \
  xorg-server-xvfb openbox xdotool xclip imagemagick dbus dunst pulseaudio nodejs python-dbus python-gobject procps-ng ttf-dejavu \
  && pacman -Scc --noconfirm
RUN useradd -m -u 1000 dev && install -d -o dev /home/dev/.cargo
USER dev
RUN rustup toolchain install 1.100.0 --profile minimal && rustup default 1.100.0
