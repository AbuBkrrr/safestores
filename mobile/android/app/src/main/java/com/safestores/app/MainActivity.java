package com.safestores.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    registerPlugin(LabelPrinterPlugin.class); // Bluetooth label printers
    super.onCreate(savedInstanceState);
  }
}
