(() => {
    const reminder = document.getElementById('bhw-monthly-reminder');
    if (!reminder) return;

    const calendar = new Intl.DateTimeFormat('en-CA', {
        timeZone:'Asia/Manila', year:'numeric', month:'numeric', day:'numeric'
    });
    const dateLabel = new Intl.DateTimeFormat('en-PH', {
        timeZone:'UTC', year:'numeric', month:'long', day:'numeric'
    });
    const title = document.getElementById('bhw-monthly-reminder-title');
    const date = document.getElementById('bhw-monthly-reminder-date');

    function updateReminder() {
        const parts = calendar.formatToParts(new Date());
        const value = type => Number(parts.find(part => part.type === type).value);
        const deadline = new Date(Date.UTC(value('year'), value('month'), 0));
        const daysLeft = deadline.getUTCDate() - value('day');
        reminder.hidden = daysLeft > 7;
        if (reminder.hidden) return;
        const timing = daysLeft === 0 ? 'due today' : daysLeft === 1 ? 'due tomorrow' : 'due in ' + daysLeft + ' days';
        const message = 'Monthly report ' + timing;
        const due = 'Submit by ' + dateLabel.format(deadline) + ' (Philippine time).';
        if (title.textContent !== message) title.textContent = message;
        if (date.textContent !== due) date.textContent = due;
    }

    document.getElementById('bhw-open-monthly-report').addEventListener('click', () => {
        if (document.getElementById('view-reports').classList.contains('hidden')) {
            document.querySelector('.nav-menu [data-target="view-reports"]')?.click();
        }
        document.getElementById('bhw-monthly-case-list-title').focus();
    });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) updateReminder();
    });
    window.addEventListener('focus', updateReminder);
    window.setInterval(updateReminder, 60_000);
    updateReminder();
})();
