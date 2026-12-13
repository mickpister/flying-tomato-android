package net.flyingtomato.handset;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * Full-Screen Embedded Terminal GUI & Dual-Tier Debian Container Launcher for Flying Tomato Android.
 *
 * Honest OS-Security Architecture:
 *  - Tier 1 (Android 15/16+ ARM64 with AOSP AVF / pKVM): Detects hardware EL2 virtualization
 *    (`android.software.virtualization_framework` / `com.android.virtualization.terminal`), where a real
 *    `crosvm` Debian VM runs with genuine guest kernel `root` (real `netstat`, `ss`, `nftables`, LUKS2).
 *  - Tier 2 (All Android 10+ devices without bootloader root): Provides an embedded full-screen terminal GUI,
 *    Termux (`com.termux`) `proot-distro` Debian launcher, and built-in `ft-netstat` backed by
 *    `TomatoVpnService` (L3 TUN `10.250.0.1/16`) so every `.tomato` / DINS / VoDINS / Exit-VPN flow is visible.
 */
public class ContainerActivity extends Activity {
    private TextView terminalView;
    private ScrollView scrollView;
    private EditText commandInput;
    private final ExecutorService shellPool = Executors.newSingleThreadExecutor();

    public static JSONObject detectContainerTiers(Activity ctx) {
        JSONObject j = new JSONObject();
        try {
            PackageManager pm = ctx.getPackageManager();
            boolean hasAvfFeature = Build.VERSION.SDK_INT >= 34
                    && pm.hasSystemFeature("android.software.virtualization_framework");
            boolean hasKvmDev = new File("/dev/kvm").exists();
            boolean hasAvfTerminalApp = isPackageInstalled(pm, "com.android.virtualization.terminal");
            boolean hasTermux = isPackageInstalled(pm, "com.termux");
            j.put("apiLevel", Build.VERSION.SDK_INT);
            j.put("abi", Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "unknown");
            j.put("tier1AvfPkvmSupported", hasAvfFeature || hasAvfTerminalApp || hasKvmDev);
            j.put("hasAvfFeature", hasAvfFeature);
            j.put("hasAvfTerminalApp", hasAvfTerminalApp);
            j.put("hasKvmDevice", hasKvmDev);
            j.put("tier2TermuxInstalled", hasTermux);
            j.put("tier2VpnServiceReady", true);
            j.put("honestRootNote",
                    hasAvfFeature || hasAvfTerminalApp
                            ? "Tier 1 AVF/pKVM available: crosvm Debian VM grants genuine guest kernel root & netstat."
                            : "Tier 2 Active: Userspace containers cannot elevate Android host UID 0; use built-in ft-netstat (VpnService L3 TUN 10.250.0.1/16) + Termux proot-distro Debian.");
        } catch (Exception ignored) {}
        return j;
    }

    private static boolean isPackageInstalled(PackageManager pm, String pkg) {
        try {
            pm.getPackageInfo(pkg, 0);
            return true;
        } catch (Exception err) {
            return false;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN, WindowManager.LayoutParams.FLAG_FULLSCREEN);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#0B0E14"));
        root.setPadding(16, 16, 16, 16);

        // Top quick-action bar
        HorizontalScrollView barScroll = new HorizontalScrollView(this);
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        addQuickBtn(bar, "ft-netstat", () -> runCommand("ft-netstat"));
        addQuickBtn(bar, "tiers", () -> runCommand("ft-tiers"));
        addQuickBtn(bar, "apt-dins", () -> runCommand("ft-apt-config"));
        addQuickBtn(bar, "Termux Debian", this::launchTermuxOrExplain);
        addQuickBtn(bar, "AVF Debian VM", this::launchAvfTerminalOrExplain);
        addQuickBtn(bar, "Close", this::finish);
        barScroll.addView(bar);
        root.addView(barScroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // Scrolling full-screen terminal output
        scrollView = new ScrollView(this);
        terminalView = new TextView(this);
        terminalView.setTypeface(Typeface.MONOSPACE);
        terminalView.setTextSize(12.5f);
        terminalView.setTextColor(Color.parseColor("#E6EDF3"));
        terminalView.setTextIsSelectable(true);
        scrollView.addView(terminalView);
        LinearLayout.LayoutParams termLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f);
        termLp.topMargin = 10;
        termLp.bottomMargin = 10;
        root.addView(scrollView, termLp);

        // Command input bar
        LinearLayout inputRow = new LinearLayout(this);
        inputRow.setOrientation(LinearLayout.HORIZONTAL);
        commandInput = new EditText(this);
        commandInput.setHint("ft-netstat | ft-tiers | ft-apt-config | id | uname -a | ip addr");
        commandInput.setHintTextColor(Color.parseColor("#7D8590"));
        commandInput.setTextColor(Color.parseColor("#58A6FF"));
        commandInput.setTypeface(Typeface.MONOSPACE);
        commandInput.setSingleLine(true);
        commandInput.setImeOptions(EditorInfo.IME_ACTION_SEND);
        commandInput.setOnEditorActionListener((v, actionId, ev) -> {
            if (actionId == EditorInfo.IME_ACTION_SEND
                    || (ev != null && ev.getKeyCode() == KeyEvent.KEYCODE_ENTER && ev.getAction() == KeyEvent.ACTION_DOWN)) {
                submitInput();
                return true;
            }
            return false;
        });
        inputRow.addView(commandInput, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        addQuickBtn(inputRow, "Run", this::submitInput);
        root.addView(inputRow, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        setContentView(root);

        appendLine("Flying Tomato v0.01 Full-Screen Container Terminal (VoDINS Always-Garlic + DINS TUN Bridge)");
        appendLine("Type 'ft-netstat', 'ft-tiers', 'ft-apt-config', or any shell command.\n");
        runCommand("ft-netstat");
    }

    private void addQuickBtn(LinearLayout parent, String label, Runnable action) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(12f);
        b.setTextColor(Color.WHITE);
        b.setBackgroundColor(Color.parseColor("#1F2937"));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.rightMargin = 8;
        b.setOnClickListener(v -> action.run());
        parent.addView(b, lp);
    }

    private void submitInput() {
        String cmd = commandInput.getText().toString().trim();
        commandInput.setText("");
        if (!cmd.isEmpty()) runCommand(cmd);
    }

    private void runCommand(String cmd) {
        appendLine("$ " + cmd);
        if (cmd.equals("ft-netstat")) {
            appendLine(TomatoVpnService.renderFtNetstat());
            return;
        }
        if (cmd.equals("ft-tiers")) {
            appendLine(detectContainerTiers(this).toString());
            appendLine("");
            return;
        }
        if (cmd.equals("ft-apt-config")) {
            appendLine("# Debian Container APT Config (routes 100% through apt.debian.bridge.tomato X25519+ML-KEM-768):");
            appendLine("Acquire::http::Proxy \"http://10.250.0.1:3128\";");
            appendLine("Acquire::https::Proxy \"http://10.250.0.1:3128\";");
            appendLine("APT::Get::AllowUnauthenticated \"false\";\n");
            return;
        }
        shellPool.execute(() -> {
            try {
                Process p = new ProcessBuilder("/system/bin/sh", "-c", cmd).redirectErrorStream(true).start();
                try (BufferedReader br = new BufferedReader(new InputStreamReader(p.getInputStream()))) {
                    String line;
                    int count = 0;
                    while ((line = br.readLine()) != null && count < 200) {
                        appendLine(line);
                        count++;
                    }
                }
                int code = p.waitFor();
                appendLine("[exit " + code + "]\n");
            } catch (Exception err) {
                appendLine("[error] " + err.getMessage() + "\n");
            }
        });
    }

    private void launchTermuxOrExplain() {
        Intent launch = getPackageManager().getLaunchIntentForPackage("com.termux");
        if (launch != null) {
            appendLine("Launching Termux (run 'proot-distro login debian' inside Termux; all *.tomato traffic routes through TomatoVpnService 10.250.0.1/16)...");
            startActivity(launch);
        } else {
            appendLine("Termux (F-Droid / GitHub termux/termux-app) not installed yet.");
            appendLine("Install Termux, then run: pkg install proot-distro && proot-distro install debian");
            appendLine("Then configure /etc/apt/apt.conf.d/99flying-tomato-dins (tap 'apt-dins' above).\n");
        }
    }

    private void launchAvfTerminalOrExplain() {
        Intent launch = getPackageManager().getLaunchIntentForPackage("com.android.virtualization.terminal");
        if (launch != null) {
            appendLine("Launching AOSP AVF/pKVM Debian Linux Terminal VM (true EL2 guest root + netstat)...");
            startActivity(launch);
        } else {
            appendLine("AOSP AVF/pKVM Terminal app not present on this device (requires Android 15/16+ with ARM64 pKVM enabled in Developer Options).");
            appendLine("Falling back to Tier 2: TomatoVpnService L3 TUN (ft-netstat) + Termux proot-distro Debian.\n");
        }
    }

    private void appendLine(String text) {
        runOnUiThread(() -> {
            terminalView.append(text + "\n");
            scrollView.post(() -> scrollView.fullScroll(ScrollView.FOCUS_DOWN));
        });
    }

    @Override
    protected void onDestroy() {
        shellPool.shutdownNow();
        super.onDestroy();
    }
}
