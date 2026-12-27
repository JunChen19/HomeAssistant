package cn.nesthub.home;

import android.content.Context;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

final class UpdateGate extends ScrollView {
    private static final int GREEN = 0xff226b52;
    private final FrameLayout center;
    private final LinearLayout card;
    private final LinearLayout heading;
    private final TextView title;
    private final TextView version;
    private final TextView status;
    private final ProgressBar progress;
    private final Button action;
    private final Button changeServer;

    UpdateGate(Context context, Runnable onAction, Runnable onChangeServer) {
        super(context);
        setFillViewport(true);
        setBackgroundColor(0xfff4f7f4);
        center = new FrameLayout(context);
        addView(center, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));
        card = new LinearLayout(context) {
            @Override protected void onMeasure(int width, int height) {
                super.onMeasure(MeasureSpec.makeMeasureSpec(Math.min(dp(440), MeasureSpec.getSize(width)),
                        MeasureSpec.EXACTLY), height);
            }
        };
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable surface = rounded(Color.WHITE, 20);
        surface.setStroke(dp(1), 0xffdae4dd);
        card.setBackground(surface);
        center.addView(card, new FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER));

        heading = new LinearLayout(context);
        heading.setGravity(Gravity.CENTER_VERTICAL);
        add(card, heading, 0);
        ImageView icon = new ImageView(context);
        icon.setImageResource(R.drawable.mark);
        heading.addView(icon, new LinearLayout.LayoutParams(dp(48), dp(48)));
        title = text(context, 25, 0xff17372c);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        if (Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true);
        add(heading, title, 0);
        version = text(context, 14, 0xff50685a);
        add(card, version, 10);
        status = text(context, 15, 0xff50685a);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        add(card, status, 16);

        progress = new ProgressBar(context, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(true);
        progress.setIndeterminateTintList(ColorStateList.valueOf(GREEN));
        add(card, progress, 16);
        action = new Button(context);
        action.setAllCaps(false);
        action.setTextSize(16);
        action.setTextColor(Color.WHITE);
        action.setMinHeight(dp(48));
        action.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33ffffff),
                rounded(GREEN, 10), null));
        action.setOnClickListener(view -> onAction.run());
        add(card, action, 0);

        changeServer = new Button(context, null, android.R.attr.borderlessButtonStyle);
        changeServer.setText("退出本机并更换地址");
        changeServer.setAllCaps(false);
        changeServer.setTextColor(GREEN);
        changeServer.setOnClickListener(view -> onChangeServer.run());
        add(card, changeServer, 4);
        arrange(getResources().getConfiguration());
        setVisibility(GONE);
    }

    @Override protected void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        arrange(config);
    }

    private void arrange(Configuration config) {
        boolean compact = config.orientation == Configuration.ORIENTATION_LANDSCAPE && config.screenHeightDp <= 500;
        int outer = dp(compact ? 8 : 28), inner = dp(compact ? 12 : 24);
        center.setPadding(dp(20), outer, dp(20), outer);
        card.setPadding(dp(24), inner, dp(24), inner);
        heading.setOrientation(compact ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        LinearLayout.LayoutParams label = (LinearLayout.LayoutParams) title.getLayoutParams();
        label.setMarginStart(dp(compact ? 12 : 0));
        label.topMargin = dp(compact ? 0 : 18);
        title.setLayoutParams(label);
        LinearLayout.LayoutParams button = (LinearLayout.LayoutParams) action.getLayoutParams();
        button.topMargin = dp(compact ? 8 : 18);
        action.setLayoutParams(button);
    }

    void show(AppUpdate update) {
        if (!update.blocksUse()) {
            setVisibility(GONE);
            return;
        }
        boolean checking = "checking".equals(update.phase());
        boolean busy = checking || "downloading".equals(update.phase());
        title.setText(update.hasRequiredUpdate() ? "需要更新栖家" : checking ? "正在检查版本" : "暂时无法检查版本");
        version.setText("当前版本 " + update.installedVersion() +
                (update.hasRequiredUpdate() ? "\n最新版本 " + update.requiredVersion() : ""));
        status.setText(checking && !update.hasRequiredUpdate() ? "" : update.summary());
        status.setVisibility(status.length() == 0 ? GONE : VISIBLE);
        progress.setVisibility(busy ? VISIBLE : GONE);
        action.setVisibility(busy ? GONE : VISIBLE);
        action.setText(update.actionLabel());
        changeServer.setVisibility(update.canChangeServer() ? VISIBLE : GONE);
        setVisibility(VISIBLE);
    }

    private void add(LinearLayout parent, View view, int margin) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(margin);
        parent.addView(view, params);
    }

    private TextView text(Context context, int size, int color) {
        TextView view = new TextView(context);
        view.setTextSize(size);
        view.setTextColor(color);
        return view;
    }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(color);
        drawable.setCornerRadius(dp(radius));
        return drawable;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
