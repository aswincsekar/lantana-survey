package org.atree.survey;

import android.content.*;
import android.content.res.ColorStateList;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.os.SystemClock;
import android.util.Log;
import android.view.*;
import android.widget.*;
import java.util.*;

/** Material Design 3 camera sweep surface. Only instructions and sampled overlays depend on analysis. */
final class ScanView extends LinearLayout implements TextureView.SurfaceTextureListener {
  interface Actions {
    void ready(ScanView view, SurfaceTexture texture);

    void lost(ScanView view, SurfaceTexture texture);

    void cancel();
  }

  final Actions actions;
  final TextureView video;
  final FrameLayout viewport;
  final ImageView overlay, ghost;
  final TextView hint;
  final ProgressBar progress;
  float aspect = .75f;
  long first, last;
  int frames, late;
  final long[] intervals = new long[1001];

  ScanView(Context c, Actions actions) {
    super(c);
    this.actions = actions;
    setOrientation(VERTICAL);
    setBackgroundColor(0xfff8faff); // md.sys.color.surface
    int pad = dp(20);
    setPadding(pad, dp(16), pad, dp(20));
    Typeface font = Typeface.createFromAsset(c.getAssets(), "google-sans.ttf");

    TextView title = new TextView(c);
    title.setText("Scanning plant patch");
    title.setTextSize(24); // M3 headline-small
    title.setTextColor(0xff191c20); // md.sys.color.on-surface
    title.setTypeface(font, Typeface.NORMAL);
    addView(title);

    hint = new TextView(c);
    hint.setTypeface(font);
    hint.setText("Point the camera at one plant and move slowly sideways.");
    hint.setTextSize(14); // M3 body-medium
    hint.setTextColor(0xff001d35); // md.sys.color.on-secondary-container
    GradientDrawable hintBg = new GradientDrawable();
    hintBg.setColor(0xffc2e7ff); // md.sys.color.secondary-container
    hintBg.setCornerRadius(dp(12)); // M3 corner-medium
    hint.setBackground(hintBg);
    hint.setPadding(dp(14), dp(10), dp(14), dp(10));
    LinearLayout.LayoutParams hintLp = new LinearLayout.LayoutParams(-1, -2);
    hintLp.topMargin = dp(10);
    hintLp.bottomMargin = dp(12);
    addView(hint, hintLp);

    FrameLayout space =
        new FrameLayout(c) {
          @Override
          protected void onMeasure(int ws, int hs) {
            int w = MeasureSpec.getSize(ws), h = MeasureSpec.getSize(hs);
            FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) viewport.getLayoutParams();
            lp.width = Math.max(1, Math.min(w, Math.round(h * aspect)));
            lp.height = Math.max(1, Math.round(lp.width / aspect));
            super.onMeasure(ws, hs);
          }
        };
    addView(space, new LinearLayout.LayoutParams(-1, 0, 1));

    viewport = new FrameLayout(c);
    GradientDrawable frameBg = new GradientDrawable();
    frameBg.setColor(0xff191c20);
    frameBg.setCornerRadius(dp(16)); // M3 corner-large
    viewport.setBackground(frameBg);
    viewport.setOutlineProvider(
        new ViewOutlineProvider() {
          @Override
          public void getOutline(View view, Outline outline) {
            outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), dp(16));
          }
        });
    viewport.setClipToOutline(true);
    space.addView(viewport, new FrameLayout.LayoutParams(1, 1, Gravity.CENTER));

    video = new TextureView(c);
    viewport.addView(video, new FrameLayout.LayoutParams(-1, -1));
    overlay = layer(c);
    ghost = layer(c);
    ghost.setAlpha(.25f);

    progress = new ProgressBar(c, null, android.R.attr.progressBarStyleHorizontal);
    progress.setProgressTintList(ColorStateList.valueOf(0xff0b57d0)); // md.sys.color.primary
    progress.setProgressBackgroundTintList(ColorStateList.valueOf(0xffd3e3fd));
    LinearLayout.LayoutParams progLp = new LinearLayout.LayoutParams(-1, dp(8));
    progLp.topMargin = dp(14);
    progLp.bottomMargin = dp(14);
    addView(progress, progLp);

    LinearLayout buttons = new LinearLayout(c);
    buttons.setGravity(Gravity.CENTER_HORIZONTAL);
    addView(buttons, new LinearLayout.LayoutParams(-1, -2));

    Button cancel = new Button(c);
    cancel.setText("Cancel scan");
    cancel.setAllCaps(false);
    cancel.setTypeface(font, Typeface.BOLD);
    cancel.setTextSize(14); // M3 label-large
    cancel.setTextColor(0xff0b57d0); // md.sys.color.primary
    GradientDrawable cancelBg = new GradientDrawable();
    cancelBg.setColor(0x00000000);
    cancelBg.setStroke(dp(1), 0xff73777f); // md.sys.color.outline
    cancelBg.setCornerRadius(dp(999)); // M3 corner-full
    cancel.setBackground(cancelBg);
    cancel.setMinimumHeight(dp(40));
    cancel.setPadding(dp(24), dp(10), dp(24), dp(10));
    cancel.setStateListAnimator(null);
    cancel.setOnClickListener(v -> actions.cancel());
    buttons.addView(cancel, new LinearLayout.LayoutParams(-2, dp(40)));

    video.setSurfaceTextureListener(this);
  }

  int dp(int value) {
    return Math.round(value * getResources().getDisplayMetrics().density);
  }

  ImageView layer(Context c) {
    ImageView image = new ImageView(c);
    image.setScaleType(ImageView.ScaleType.FIT_XY);
    viewport.addView(image, new FrameLayout.LayoutParams(-1, -1));
    return image;
  }

  void aspect(int width, int height) {
    if (width > 0 && height > 0) {
      aspect = (float) width / height;
      ((View) viewport.getParent()).requestLayout();
    }
  }

  public void onSurfaceTextureAvailable(SurfaceTexture surface, int width, int height) {
    actions.ready(this, surface);
  }

  public void onSurfaceTextureSizeChanged(SurfaceTexture surface, int width, int height) {}

  public boolean onSurfaceTextureDestroyed(SurfaceTexture surface) {
    actions.lost(this, surface);
    if (frames > 1 && last > first) {
      int sum = 0, p95 = 0;
      for (; p95 < 1000; p95++) {
        sum += intervals[p95];
        if (sum >= Math.ceil((frames - 1) * .95)) break;
      }
      Log.i(
          "Fieldbook",
          String.format(
              Locale.ROOT,
              "Native preview %.1f fps, p95 interval %d ms, gaps over 100 ms %d",
              (frames - 1) * 1000.0 / (last - first),
              p95,
              late));
    }
    return false;
  }

  public void onSurfaceTextureUpdated(SurfaceTexture surface) {
    long now = SystemClock.elapsedRealtime();
    if (frames == 0) first = now;
    else {
      long gap = now - last;
      intervals[(int) Math.min(1000, gap)]++;
      if (gap > 100) late++;
    }
    last = now;
    frames++;
  }
}
