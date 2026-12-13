/**
 * Source: github.com/shadcnblocks/kibo (MIT)
 * Vendored from: packages/relative-time/index.tsx（shadcnblocks/kibo，commit 3d63cdb）
 * 取得方式：https://raw.githubusercontent.com/shadcnblocks/kibo/main/packages/relative-time/index.tsx
 *
 * 本地修改（僅為符合本專案的語系與視覺規範，結構與 API 保持一致）：
 *  1. import 路徑改成本 repo 相對路徑。
 *  2. formatDate／formatTime 改為可傳入 locale（預設 zh-TW），原本寫死 en-US。
 *  3. 設計 token 名稱換成本專案的中性階（text-fg-2 / bg-ink-800 / rounded-key）。
 */
"use client";

import { useControllableState } from "@radix-ui/react-use-controllable-state";
import {
  createContext,
  type HTMLAttributes,
  useContext,
  useEffect,
} from "react";

import { cn } from "../../lib/utils";

const formatDate = (
  date: Date,
  timeZone: string,
  locale: string,
  options?: Intl.DateTimeFormatOptions
) =>
  new Intl.DateTimeFormat(
    locale,
    options ?? {
      dateStyle: "long",
      timeZone,
    }
  ).format(date);

const formatTime = (
  date: Date,
  timeZone: string,
  locale: string,
  options?: Intl.DateTimeFormatOptions
) =>
  new Intl.DateTimeFormat(
    locale,
    options ?? {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZone,
    }
  ).format(date);

type RelativeTimeContextType = {
  time: Date;
  locale: string;
  dateFormatOptions?: Intl.DateTimeFormatOptions;
  timeFormatOptions?: Intl.DateTimeFormatOptions;
};

const RelativeTimeContext = createContext<RelativeTimeContextType>({
  time: new Date(),
  locale: "zh-TW",
  dateFormatOptions: {
    dateStyle: "long",
  },
  timeFormatOptions: {
    hour: "2-digit",
    minute: "2-digit",
  },
});

export type RelativeTimeProps = HTMLAttributes<HTMLDivElement> & {
  time?: Date;
  defaultTime?: Date;
  onTimeChange?: (time: Date) => void;
  locale?: string;
  dateFormatOptions?: Intl.DateTimeFormatOptions;
  timeFormatOptions?: Intl.DateTimeFormatOptions;
};

export const RelativeTime = ({
  time: controlledTime,
  defaultTime = new Date(),
  onTimeChange,
  locale = "zh-TW",
  dateFormatOptions,
  timeFormatOptions,
  className,
  ...props
}: RelativeTimeProps) => {
  const [time, setTime] = useControllableState<Date>({
    defaultProp: defaultTime,
    prop: controlledTime,
    onChange: onTimeChange,
  });

  useEffect(() => {
    if (controlledTime) {
      return;
    }

    const interval = setInterval(() => {
      setTime(new Date());
    }, 1000);

    return () => clearInterval(interval);
  }, [setTime, controlledTime]);

  return (
    <RelativeTimeContext.Provider
      value={{
        time: time ?? defaultTime,
        locale,
        dateFormatOptions,
        timeFormatOptions,
      }}
    >
      <div className={cn("grid gap-2", className)} {...props} />
    </RelativeTimeContext.Provider>
  );
};

export type RelativeTimeZoneProps = HTMLAttributes<HTMLDivElement> & {
  zone: string;
  dateFormatOptions?: Intl.DateTimeFormatOptions;
  timeFormatOptions?: Intl.DateTimeFormatOptions;
};

export type RelativeTimeZoneContextType = {
  zone: string;
};

const RelativeTimeZoneContext = createContext<RelativeTimeZoneContextType>({
  zone: "UTC",
});

export const RelativeTimeZone = ({
  zone,
  className,
  ...props
}: RelativeTimeZoneProps) => (
  <RelativeTimeZoneContext.Provider value={{ zone }}>
    <div
      className={cn(
        "flex items-center justify-between gap-1.5 text-label",
        className
      )}
      {...props}
    />
  </RelativeTimeZoneContext.Provider>
);

export type RelativeTimeZoneDisplayProps = HTMLAttributes<HTMLDivElement>;

export const RelativeTimeZoneDisplay = ({
  className,
  ...props
}: RelativeTimeZoneDisplayProps) => {
  const { time, timeFormatOptions, locale } = useContext(RelativeTimeContext);
  const { zone } = useContext(RelativeTimeZoneContext);
  const display = formatTime(time, zone, locale, timeFormatOptions);

  return (
    <div
      className={cn("pl-8 text-fg-2 tabular-nums", className)}
      {...props}
    >
      {display}
    </div>
  );
};

export type RelativeTimeZoneDateProps = HTMLAttributes<HTMLDivElement>;

export const RelativeTimeZoneDate = ({
  className,
  ...props
}: RelativeTimeZoneDateProps) => {
  const { time, dateFormatOptions, locale } = useContext(RelativeTimeContext);
  const { zone } = useContext(RelativeTimeZoneContext);
  const display = formatDate(time, zone, locale, dateFormatOptions);

  return (
    <div className={cn("text-fg-2", className)} {...props}>
      {display}
    </div>
  );
};

export type RelativeTimeZoneLabelProps = HTMLAttributes<HTMLDivElement>;

export const RelativeTimeZoneLabel = ({
  className,
  ...props
}: RelativeTimeZoneLabelProps) => (
  <div
    className={cn(
      "flex h-4 items-center justify-center rounded-key bg-ink-800 px-1.5 font-mono text-label text-fg-3",
      className
    )}
    {...props}
  />
);
