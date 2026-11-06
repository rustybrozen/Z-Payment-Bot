# PROJECT MAP

- Tech Stack: Node.js (CommonJS), Express, node-telegram-bot-api, SQLite3, SePay webhook
- Entry: bot.js

## 1. Modules
- bot.js : Core bot logic, command handlers, cron schedule, SQLite persistence, and SePay webhook receiver.
- data/ : SQLite database directory storing users and monthly payment records.
- Dockerfile : Containerization setup for deployment.

## 2. Core Data/State Flow
- User registration via bot command (/dangky) saved to SQLite users table.
- Scheduled cron or admin triggers monthly payments and sends QR bills to unpaid members.
- SePay webhook receives bank transfer alerts, verifies token, matches transaction code, and marks payment status.
- Admin receives daily status reports and real-time payment notifications.
