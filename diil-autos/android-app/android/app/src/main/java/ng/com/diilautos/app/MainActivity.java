package ng.com.diilautos.app;

import android.net.http.SslError;
import android.os.Bundle;
import android.webkit.SslErrorHandler;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    registerPlugin(LabelPrinterPlugin.class); // Bluetooth label printers (QR tags)
    super.onCreate(savedInstanceState);
    // The shop server (on the shop's own network) uses its own certificate.
    // Trust it only for private network addresses, never for internet sites.
    bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
      @Override
      public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
        String host = android.net.Uri.parse(error.getUrl()).getHost();
        if (host != null && host.matches("^(10\\..*|192\\.168\\..*|172\\.(1[6-9]|2[0-9]|3[01])\\..*)$")) handler.proceed();
        else handler.cancel();
      }
    });
  }
}
