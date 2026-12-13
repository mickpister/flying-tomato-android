package net.flyingtomato.handset;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

public class ListenService extends Service {
    static final String CHANNEL = "listen";
    static final int NOTE = 7;
    /** Stay safely under Android 14+'s 6-hour dataSync foreground service limit. */
    private static final long WAKELOCK_TIMEOUT_MS = 5L * 60L * 60L * 1000L;
    private static volatile boolean running;
    private PowerManager.WakeLock wakeLock;

    public static boolean isRunning() {
        return running;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26 && manager != null && manager.getNotificationChannel(CHANNEL) == null) {
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Listening", NotificationManager.IMPORTANCE_LOW));
        }
        Notification note =
                new Notification.Builder(this, CHANNEL)
                        .setContentTitle("Flying Tomato is listening")
                        .setContentText("Alerts stay on while this is showing. Turn it off in Alerts.")
                        .setSmallIcon(android.R.drawable.stat_notify_chat)
                        .setOngoing(true)
                        .build();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTE, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTE, note);
        }
        acquireWakeLock();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        acquireWakeLock();
        return START_STICKY;
    }

    /** Android 14 (API 34) foreground service timeout callback. */
    @Override
    public void onTimeout(int startId) {
        releaseWakeLock();
        stopSelf(startId);
    }

    /** Android 15 (API 35+) typed foreground service timeout callback (dataSync 6-hour limit). */
    public void onTimeout(int startId, int fgsType) {
        releaseWakeLock();
        stopSelf(startId);
    }

    @Override
    public void onDestroy() {
        running = false;
        releaseWakeLock();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager power = getSystemService(PowerManager.class);
                if (power == null) return;
                wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FlyingTomato:ListenService");
                wakeLock.setReferenceCounted(false);
            }
            if (!wakeLock.isHeld()) {
                wakeLock.acquire(WAKELOCK_TIMEOUT_MS);
            }
        } catch (Exception ignored) {
            // Best-effort wake lock; do not crash the foreground service if denied by the ROM.
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {
            // Already released.
        } finally {
            wakeLock = null;
        }
    }
}
