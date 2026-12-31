// Dates and sizes as the user reads them.

import { language, texts } from "./texts.js";

const day = 24 * 60 * 60 * 1000;
/// The language is that of the app, but whether a day has 12 or 24 hours is that of the system.
const { hourCycle } = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions();
const time = new Intl.DateTimeFormat(language, { hour: "numeric", minute: "2-digit", hourCycle });
const weekday = new Intl.DateTimeFormat(language, { weekday: "long" });
const date = new Intl.DateTimeFormat(texts.dateLanguage, { day: "numeric", month: "long" });
const dateWithYear = new Intl.DateTimeFormat(texts.dateLanguage, { day: "numeric", month: "long", year: "numeric" });

const startOfDay = moment => new Date(moment.getFullYear(), moment.getMonth(), moment.getDate()).getTime();
/// How many midnights ago it was.
const daysAgo = moment => Math.round((startOfDay(new Date()) - startOfDay(moment)) / day);

/// `seconds` since 1970, as in all messages of the bouncer.
export const formatTime = seconds => time.format(new Date(seconds * 1000));

export function formatDay(seconds) {
	const moment = new Date(seconds * 1000);

	return moment.getFullYear() === new Date().getFullYear() ? date.format(moment) : dateWithYear.format(moment);
}

/// "Yesterday", a day of the last week, or the date.
function formatPastDay(seconds) {
	const moment = new Date(seconds * 1000);
	const days = daysAgo(moment);

	return days === 1 ? texts.yesterday : days > 1 && days < 7 ? weekday.format(moment) : formatDay(seconds);
}

const isToday = seconds => daysAgo(new Date(seconds * 1000)) === 0;

/// For lists: the time today, and only the day before.
export const formatShort = seconds => isToday(seconds) ? formatTime(seconds) : formatPastDay(seconds);

/// For lines of the chat: the day only if it isn't today.
export const formatLine = seconds => isToday(seconds) ? formatTime(seconds) : texts.dayAndTime(formatPastDay(seconds), formatTime(seconds));

/// The day also for today.
export const formatMoment = seconds => texts.dayAndTime(isToday(seconds) ? texts.today : formatPastDay(seconds), formatTime(seconds));

const megabyte = 1_000_000;

export const formatSize = bytes => bytes < megabyte ? texts.kilobytes(Math.max(1, Math.round(bytes / 1000))) : texts.megabytes((bytes / megabyte).toLocaleString(language, { maximumFractionDigits: 1 }));

/// Minutes and seconds, for what is over soon.
export const formatClock = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
