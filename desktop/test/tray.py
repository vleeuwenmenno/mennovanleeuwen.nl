# A stand-in for the desktop's tray (org.kde.StatusNotifierWatcher), for desktop/test/shell.ts.
# Prints each icon's title and menu, and chooses the menu item named on standard input.
import sys, threading, dbus, dbus.service
from dbus.mainloop.glib import DBusGMainLoop, threads_init
from gi.repository import GLib

W = 'org.kde.StatusNotifierWatcher'
threads_init()
DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
item = None


def menu():
    props = dbus.Interface(bus.get_object(*item), 'org.freedesktop.DBus.Properties')
    path = str(props.Get('org.kde.StatusNotifierItem', 'Menu'))
    m = dbus.Interface(bus.get_object(item[0], path), 'com.canonical.dbusmenu')
    _, (_, _, children) = m.GetLayout(0, -1, ['label'])
    return m, {str(c[1].get('label', '')).replace('_', ''): c[0] for c in children}


def describe():
    print('menu:', ', '.join(menu()[1]), flush=True)


class Watcher(dbus.service.Object):
    @dbus.service.method(W, in_signature='s', sender_keyword='sender')
    def RegisterStatusNotifierItem(self, service, sender):
        global item
        item = (sender, service) if service.startswith('/') else (service, '/StatusNotifierItem')
        print('icon', flush=True)
        GLib.timeout_add(500, lambda: describe())

    @dbus.service.method(W, in_signature='s')
    def RegisterStatusNotifierHost(self, service):
        pass

    @dbus.service.method('org.freedesktop.DBus.Properties', in_signature='ss', out_signature='v')
    def Get(self, i, p):
        return self.GetAll(i)[p]

    @dbus.service.method('org.freedesktop.DBus.Properties', in_signature='s', out_signature='a{sv}')
    def GetAll(self, i):
        return {'IsStatusNotifierHostRegistered': True, 'ProtocolVersion': 0, 'RegisteredStatusNotifierItems': dbus.Array([], signature='s')}

    @dbus.service.signal(W)
    def StatusNotifierHostRegistered(self):
        pass


def choose(label):
    m, items = menu()
    m.Event(items[label], 'clicked', dbus.Int32(0), dbus.UInt32(0))


def read():
    for line in sys.stdin:
        GLib.idle_add(choose, line.strip())


name = dbus.service.BusName(W, bus)
w = Watcher(bus, '/StatusNotifierWatcher')
w.StatusNotifierHostRegistered()
threading.Thread(target=read, daemon=True).start()
GLib.MainLoop().run()
