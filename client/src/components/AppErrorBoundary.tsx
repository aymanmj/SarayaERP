import React from "react";
import {
  canAttemptChunkReload,
  forceCleanReload,
  isChunkLoadError,
  recoverFromChunkError,
} from "../utils/chunkRecovery";

interface AppErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  isChunkError: boolean;
  isRecovering: boolean;
}

export class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  AppErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: "",
      isChunkError: false,
      isRecovering: false,
    };
  }

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    const message =
      error instanceof Error && error.message
        ? error.message
        : "Unexpected rendering error";
    const chunkError = isChunkLoadError(error);
    const recovering = chunkError && canAttemptChunkReload();
    return {
      hasError: true,
      errorMessage: message,
      isChunkError: chunkError,
      isRecovering: recovering,
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error("[AppErrorBoundary]", error, info?.componentStack);
    if (isChunkLoadError(error) && this.state.isRecovering) {
      void recoverFromChunkError();
    }
  }

  private handleReload = (): void => {
    void forceCleanReload();
  };

  private handleGoHome = (): void => {
    window.location.assign("/");
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isEn =
      typeof window !== "undefined" &&
      (localStorage.getItem("language") === "en" ||
        document.documentElement.lang === "en");

    if (this.state.isChunkError && this.state.isRecovering) {
      return (
        <div
          dir={isEn ? "ltr" : "rtl"}
          className="min-h-screen w-full bg-slate-950 text-slate-100 flex items-center justify-center p-6"
        >
          <div className="max-w-md w-full rounded-2xl bg-slate-900 border border-slate-800 shadow-2xl p-6 text-center space-y-4">
            <div className="mx-auto w-10 h-10 rounded-full border-2 border-sky-500 border-t-transparent animate-spin" />
            <h1 className="text-lg font-bold text-white">
              {isEn
                ? "Updating to the latest version..."
                : "جاري تحديث واجهة النظام للنسخة الأحدث..."}
            </h1>
            <p className="text-sm text-slate-400 leading-relaxed">
              {isEn
                ? "A newer release was deployed. Refreshing automatically to load the updated screen."
                : "تم نشر تحديث جديد للمنظومة؛ يتم الآن تحديث الصفحة تلقائياً لتحميل الشاشة المحدّثة."}
            </p>
          </div>
        </div>
      );
    }

    if (this.state.isChunkError) {
      return (
        <div
          dir={isEn ? "ltr" : "rtl"}
          className="min-h-screen w-full bg-slate-950 text-slate-100 flex items-center justify-center p-6"
        >
          <div className="max-w-md w-full rounded-2xl bg-slate-900 border border-slate-800 shadow-2xl p-6 text-center space-y-4">
            <div className="mx-auto w-12 h-12 rounded-full bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 text-2xl">
              ↻
            </div>
            <h1 className="text-xl font-bold text-white">
              {isEn ? "System update required" : "يتطلب تحديث الصفحة"}
            </h1>
            <p className="text-sm text-slate-400 leading-relaxed">
              {isEn
                ? "Your browser holds an outdated screen bundle or the connection was interrupted. Click Reload to fetch the latest version."
                : "المتصفح يحتفظ بنسخة قديمة من الشاشة أو انقطع الاتصال مؤقتاً. اضغط على إعادة التحميل لجلب النسخة الأحدث."}
            </p>
            {this.state.errorMessage && (
              <details className="text-start bg-slate-950/70 border border-slate-800 rounded-xl p-3 text-xs text-slate-400">
                <summary className="cursor-pointer select-none font-medium text-slate-300">
                  {isEn ? "Technical details" : "التفاصيل التقنية"}
                </summary>
                <p className="mt-2 font-mono break-all text-amber-300">
                  {this.state.errorMessage}
                </p>
              </details>
            )}
            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={this.handleReload}
                className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-medium transition"
              >
                {isEn ? "Reload Page" : "إعادة تحميل الصفحة"}
              </button>
              <button
                type="button"
                onClick={this.handleGoHome}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium transition"
              >
                {isEn ? "Dashboard" : "لوحة التحكم"}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        dir={isEn ? "ltr" : "rtl"}
        className="min-h-screen w-full bg-slate-950 text-slate-100 flex items-center justify-center p-6"
      >
        <div className="max-w-md w-full rounded-2xl bg-slate-900 border border-slate-800 shadow-2xl p-6 text-center space-y-4">
          <div className="mx-auto w-12 h-12 rounded-full bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 text-2xl">
            !
          </div>
          <h1 className="text-xl font-bold text-white">
            {isEn ? "Something went wrong" : "حدث خطأ غير متوقع في الواجهة"}
          </h1>
          <p className="text-sm text-slate-400 leading-relaxed">
            {isEn
              ? "An unexpected display error occurred. Your saved data is safe. Please reload the page or return to the dashboard."
              : "واجهت الشاشة خطأً غير متوقع أثناء العرض. بياناتك المحفوظة آمنة؛ يمكنك إعادة تحميل الصفحة أو العودة إلى لوحة التحكم."}
          </p>
          {this.state.errorMessage && (
            <details className="text-start bg-slate-950/70 border border-slate-800 rounded-xl p-3 text-xs text-slate-400">
              <summary className="cursor-pointer select-none font-medium text-slate-300">
                {isEn ? "Technical details" : "التفاصيل التقنية"}
              </summary>
              <p className="mt-2 font-mono break-all text-rose-300">
                {this.state.errorMessage}
              </p>
            </details>
          )}
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={this.handleReload}
              className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-medium transition"
            >
              {isEn ? "Reload Page" : "إعادة تحميل الصفحة"}
            </button>
            <button
              type="button"
              onClick={this.handleGoHome}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium transition"
            >
              {isEn ? "Dashboard" : "لوحة التحكم"}
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export default AppErrorBoundary;
