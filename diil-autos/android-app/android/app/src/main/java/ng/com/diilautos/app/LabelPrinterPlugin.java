package ng.com.diilautos.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * Bluetooth label printers (FlashLabel Y810BT/Y812BT, A318BT and other TSPL printers) over
 * classic Bluetooth serial (SPP). The web page builds the TSPL bytes; this only finds the
 * printer and sends them, one label at a time, checking a TSPL printer is ready (ESC h) first.
 * Y50-type printers get "YPL" frames built by the page; the bytes go out the same way.
 */
@CapacitorPlugin(
  name = "LabelPrinter",
  permissions = {
    @Permission(alias = "bt", strings = { Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_SCAN }),
    @Permission(alias = "loc", strings = { Manifest.permission.ACCESS_FINE_LOCATION })
  }
)
public class LabelPrinterPlugin extends Plugin {
  private static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
  private static final Pattern LABEL = Pattern.compile("^(Y\\d|A3|A4|A5|Q3|QR|D3|J5|F5|M3|T6|X4|W3|P80|PR40|ITPP|RH-|LTK|DMD|AY3).*", Pattern.CASE_INSENSITIVE);
  private BluetoothSocket socket;
  private String socketAddress;

  private BluetoothAdapter adapter() {
    BluetoothManager m = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
    return m == null ? null : m.getAdapter();
  }

  /** Android 12+ asks for "Nearby devices"; older versions need location to search. */
  private boolean ensurePermission(PluginCall call) {
    if (Build.VERSION.SDK_INT >= 31) {
      if (getPermissionState("bt") != PermissionState.GRANTED) { requestPermissionForAlias("bt", call, "afterPermission"); return false; }
    } else if ("discover".equals(call.getMethodName()) && getPermissionState("loc") != PermissionState.GRANTED) {
      requestPermissionForAlias("loc", call, "afterPermission"); return false;
    }
    BluetoothAdapter a = adapter();
    if (a == null) { call.reject("This phone has no Bluetooth"); return false; }
    if (!a.isEnabled()) { call.reject("Turn on Bluetooth, then try again"); return false; }
    return true;
  }

  @PermissionCallback
  private void afterPermission(PluginCall call) {
    boolean ok = Build.VERSION.SDK_INT >= 31 ? getPermissionState("bt") == PermissionState.GRANTED
      : !"discover".equals(call.getMethodName()) || getPermissionState("loc") == PermissionState.GRANTED;
    if (!ok) { call.reject("Allow “Nearby devices” for this app to use the Bluetooth printer"); return; }
    switch (call.getMethodName()) {
      case "paired": paired(call); break;
      case "discover": discover(call); break;
      default: print(call);
    }
  }

  private static JSObject describe(BluetoothDevice d, String name) {
    JSObject o = new JSObject();
    o.put("name", name == null ? "" : name);
    o.put("address", d.getAddress());
    o.put("likely", name != null && LABEL.matcher(name).matches());
    return o;
  }

  @SuppressLint("MissingPermission")
  private static boolean skip(String name) { return name != null && name.toUpperCase().endsWith("LE"); } // the printer's BLE twin

  @SuppressLint("MissingPermission")
  private JSArray bonded() {
    JSArray out = new JSArray();
    for (BluetoothDevice d : adapter().getBondedDevices()) if (!skip(d.getName())) out.put(describe(d, d.getName()));
    return out;
  }

  @PluginMethod
  public void paired(PluginCall call) {
    if (!ensurePermission(call)) return;
    JSObject r = new JSObject(); r.put("devices", bonded()); call.resolve(r);
  }

  /** Searches for nearby printers for a few seconds (paired ones are included). */
  @SuppressLint("MissingPermission")
  @PluginMethod
  public void discover(PluginCall call) {
    if (!ensurePermission(call)) return;
    final BluetoothAdapter a = adapter();
    final Map<String, JSObject> found = new LinkedHashMap<>();
    for (BluetoothDevice d : a.getBondedDevices()) if (!skip(d.getName())) found.put(d.getAddress(), describe(d, d.getName()));
    final Context ctx = getContext();
    final boolean[] done = { false };
    final BroadcastReceiver rx = new BroadcastReceiver() {
      @Override public void onReceive(Context c, Intent i) {
        if (BluetoothDevice.ACTION_FOUND.equals(i.getAction())) {
          BluetoothDevice d = i.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
          String name = i.getStringExtra(BluetoothDevice.EXTRA_NAME);
          if (name == null && d != null) name = d.getName();
          if (d != null && name != null && !skip(name)) found.put(d.getAddress(), describe(d, name));
        }
      }
    };
    IntentFilter f = new IntentFilter(BluetoothDevice.ACTION_FOUND);
    if (Build.VERSION.SDK_INT >= 33) ctx.registerReceiver(rx, f, Context.RECEIVER_EXPORTED); else ctx.registerReceiver(rx, f);
    a.cancelDiscovery();
    a.startDiscovery();
    int seconds = Math.max(4, Math.min(20, call.getInt("seconds", 10)));
    new Handler(Looper.getMainLooper()).postDelayed(() -> {
      if (done[0]) return; done[0] = true;
      try { a.cancelDiscovery(); } catch (Exception ignored) { }
      try { ctx.unregisterReceiver(rx); } catch (Exception ignored) { }
      JSArray list = new JSArray();
      for (JSObject o : found.values()) if (o.optBoolean("likely")) list.put(o); // label printers first
      for (JSObject o : found.values()) if (!o.optBoolean("likely")) list.put(o);
      JSObject r = new JSObject(); r.put("devices", list); call.resolve(r);
    }, seconds * 1000L);
  }

  @SuppressLint("MissingPermission")
  private synchronized BluetoothSocket connect(String address) throws Exception {
    if (socket != null && socket.isConnected() && address.equals(socketAddress)) return socket;
    closeSocket();
    BluetoothAdapter a = adapter();
    a.cancelDiscovery();
    BluetoothDevice d = a.getRemoteDevice(address);
    Exception last = null;
    for (int attempt = 0; attempt < 4; attempt++) {
      try {
        BluetoothSocket s = attempt % 2 == 0 ? d.createRfcommSocketToServiceRecord(SPP) : d.createInsecureRfcommSocketToServiceRecord(SPP);
        s.connect();
        socket = s; socketAddress = address;
        return s;
      } catch (Exception e) { last = e; Thread.sleep(400); }
    }
    throw new Exception("Could not connect to the printer. Turn it on, close the FlashLabel app, and try again." + (last != null ? " (" + last.getMessage() + ")" : ""));
  }

  private synchronized void closeSocket() {
    try { if (socket != null) socket.close(); } catch (Exception ignored) { }
    socket = null; socketAddress = null;
  }

  /** ESC h: 0 = ready, bit0 busy, bit1 cover open, bit2 no paper, bit3 low battery; -1 = no answer. */
  private static int status(InputStream in, OutputStream out) throws Exception {
    while (in.available() > 0) in.read();
    out.write(new byte[] { 0x1B, 0x68 }); out.flush();
    long end = System.currentTimeMillis() + 1500;
    while (System.currentTimeMillis() < end) {
      if (in.available() > 0) return in.read() & 0xFF;
      Thread.sleep(30);
    }
    return -1;
  }

  /** data: base64 TSPL bytes (one block), or pages: [base64, …] (one label each). */
  @PluginMethod
  public void print(PluginCall call) {
    if (!ensurePermission(call)) return;
    final String address = call.getString("address");
    if (address == null || address.isEmpty()) { call.reject("Choose the label printer first"); return; }
    final JSArray pages = call.getArray("pages");
    final String data = call.getString("data");
    final boolean escStatus = call.getBoolean("escStatus", true); // TSPL printers answer ESC h; Y50-type printers don't
    new Thread(() -> {
      try {
        BluetoothSocket s;
        try { s = connect(address); s.getOutputStream().write(new byte[0]); }
        catch (Exception e) { closeSocket(); s = connect(address); }
        InputStream in = s.getInputStream(); OutputStream out = s.getOutputStream();
        int n = pages != null ? pages.length() : 1;
        for (int p = 0; p < n; p++) {
          byte[] bytes = Base64.decode(pages != null ? pages.getString(p) : data, Base64.DEFAULT);
          long until = System.currentTimeMillis() + 20000;
          while (escStatus) {
            int st = status(in, out);
            if (st == -1 || st == 0 || st == 0x08) break; // some printers don't answer; low battery still prints
            if ((st & 0x04) != 0) throw new Exception("The printer is out of labels");
            if ((st & 0x02) != 0) throw new Exception("The printer cover is open");
            if (System.currentTimeMillis() > until) throw new Exception("The printer stayed busy");
            Thread.sleep(500);
          }
          for (int i = 0; i < bytes.length; i += 3000) { out.write(bytes, i, Math.min(3000, bytes.length - i)); out.flush(); }
          Thread.sleep(p + 1 < n ? (escStatus ? 1000 : 2500) : 600);
        }
        JSObject r = new JSObject(); r.put("printed", n); call.resolve(r);
      } catch (Exception e) {
        closeSocket();
        call.reject(e.getMessage() == null ? "Printing failed" : e.getMessage());
      }
    }).start();
  }

  @Override
  protected void handleOnDestroy() { closeSocket(); }
}
