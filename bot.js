require('dotenv').config();
const fs = require('fs');
const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const bodyParser = require('body-parser');
const sqlite3 = require('sqlite3');
const { open } = require('sqlite');
const cron = require('node-cron');

process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled Rejection:', reason);
});

process.on('uncaughtException', (err) => {
    console.error('Uncaught Exception:', err);
});

const ADMIN_IDS = (process.env.ADMIN_ID || '').split(',').map(id => id.trim()).filter(Boolean);
const isAdmin = (id) => ADMIN_IDS.includes(String(id));
const notifyAdmins = (text) => Promise.all(ADMIN_IDS.map(id => bot.sendMessage(id, text).catch(() => {})));
const TOKEN = process.env.ZAPPS_TOKEN;
const BANK_ID = process.env.BANK_ID;
const ACCOUNT_NO = process.env.ACCOUNT_NO;
const ACCOUNT_NAME = process.env.ACCOUNT_NAME;
const TX_PREFIX = process.env.TX_PREFIX || 'YTPF';

const bot = new TelegramBot(TOKEN, {
    polling: false,
    baseApiUrl: process.env.BASE_API
});

const app = express();
app.use(bodyParser.json());

let db;
let activeTest = null;

function getCurrentMonthKey() {
    const d = new Date();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${month}-${year}`;
}

function getCleanMonthKey() {
    const d = new Date();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${month}${year}`;
}

(async () => {
    if (!fs.existsSync('./data')) {
        fs.mkdirSync('./data');
    }

    db = await open({
        filename: './data/database.sqlite',
        driver: sqlite3.Database
    });

    await db.exec(`
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            name TEXT,
            status TEXT DEFAULT 'pending',
            joined_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS config (
            key TEXT PRIMARY KEY,
            value TEXT
        );
        CREATE TABLE IF NOT EXISTS payments (
            user_id TEXT,
            month_key TEXT,
            status TEXT DEFAULT 'unpaid',
            transaction_code TEXT,
            amount_paid INTEGER DEFAULT 0,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, month_key)
        );
        CREATE TABLE IF NOT EXISTS processed_transactions (
            id TEXT PRIMARY KEY,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
    `);

    try {
        await db.run("ALTER TABLE payments ADD COLUMN amount_paid INTEGER DEFAULT 0");
    } catch (e) { }

    const configDay = await db.get("SELECT value FROM config WHERE key = 'payment_day'");
    if (!configDay) {
        await db.run("INSERT INTO config (key, value) VALUES ('payment_day', '1')");
    }

    const configAmount = await db.get("SELECT value FROM config WHERE key = 'amount'");
    if (!configAmount) {
        await db.run("INSERT INTO config (key, value) VALUES ('amount', ?)", [process.env.DEFAULT_AMOUNT || '30000']);
    }

    console.log("Hệ thống đã khởi động thành công.");
})();

const WEBHOOK_PATH = '/webhook/receive';

app.post(WEBHOOK_PATH, (req, res) => {
    bot.processUpdate(req.body);
    res.sendStatus(200);
});

bot.onText(/\/batthongbaoadmin/, async (msg) => {
    if (!isAdmin(msg.chat.id)) return;
    const current = await db.get("SELECT value FROM config WHERE key = 'notify_admin'");
    const nextVal = current?.value === '1' ? '0' : '1';
    await db.run("INSERT OR REPLACE INTO config (key, value) VALUES ('notify_admin', ?)", [nextVal]);
    bot.sendMessage(msg.chat.id, `Đã ${nextVal === '1' ? 'BẬT' : 'TẮT'} gửi thông báo QR cho Admin.`);
});

async function resolveActiveUser(targetInput) {
    const cleanInput = String(targetInput).trim();
    const indexNum = parseInt(cleanInput, 10);

    const activeUsers = await db.all(
        "SELECT id, name FROM users WHERE status = 'active' ORDER BY joined_at ASC, id ASC"
    );

    if (!isNaN(indexNum) && String(indexNum) === cleanInput && indexNum >= 1 && indexNum <= activeUsers.length) {
        return activeUsers[indexNum - 1];
    }

    const directUser = await db.get("SELECT id, name FROM users WHERE id = ?", [cleanInput]);
    return directUser || null;
}

async function checkCompletionAndNotify(monthKey) {
    try {
        const totalActive = await db.get("SELECT count(*) as count FROM users WHERE status = 'active'");
        const totalPaid = await db.get("SELECT count(*) as count FROM payments WHERE month_key = ? AND status = 'paid'", [monthKey]);

        if (totalActive.count > 0 && totalPaid.count === totalActive.count) {
            const notified = await db.get("SELECT value FROM config WHERE key = 'notified_full_month'");
            if (notified?.value !== monthKey) {
                await db.run("INSERT OR REPLACE INTO config (key, value) VALUES ('notified_full_month', ?)", [monthKey]);
                notifyAdmins(`Tất cả thành viên đã đóng đủ tiền tháng ${monthKey}!`);
            }
        }
    } catch (e) {
        console.error(e);
    }
}

app.post('/sw', async (req, res) => {
    try {
        const sepayHeader = req.headers['authorization'];
        const myToken = process.env.SEPAY_API_TOKEN;

        if (!sepayHeader || !myToken || (sepayHeader.trim() !== `Apikey ${myToken}` && sepayHeader.trim() !== myToken)) {
            return res.status(401).json({ success: false, message: "Unauthorized" });
        }

        const data = req.body;
        if (data.transferType !== 'in') return res.json({ success: true });

        const txId = data.id ? String(data.id) : null;
        if (txId) {
            const existingTx = await db.get("SELECT id FROM processed_transactions WHERE id = ?", [txId]);
            if (existingTx) {
                return res.json({ success: true });
            }
        }

        const content = (data.content || '').toLowerCase();
        const incomingAmount = parseInt(data.transferAmount) || 0;

        if (activeTest && content.includes(activeTest.code.toLowerCase())) {
            await bot.sendMessage(activeTest.chatId, `[TEST WEBHOOK OK]\nĐã nhận webhook SePay!\nMã: ${activeTest.code}\nSố tiền: ${incomingAmount} VNĐ\nNội dung: ${data.content}`);
            activeTest = null;
            return res.json({ success: true });
        }

        const pendingPayments = await db.all("SELECT * FROM payments WHERE status = 'unpaid'");
        const configAmt = await db.get("SELECT value FROM config WHERE key = 'amount'");
        const requiredAmount = parseInt(configAmt ? configAmt.value : (process.env.DEFAULT_AMOUNT || '30000'));

        for (const payment of pendingPayments) {
            if (payment.transaction_code && content.includes(payment.transaction_code.toLowerCase())) {
                if (txId) {
                    await db.run("INSERT OR IGNORE INTO processed_transactions (id) VALUES (?)", [txId]);
                }

                const user = await db.get("SELECT name FROM users WHERE id = ?", [payment.user_id]);
                const userUnpaids = await db.all(
                    "SELECT * FROM payments WHERE user_id = ? AND status = 'unpaid' ORDER BY (substr(month_key, 4, 4) || substr(month_key, 1, 2)) ASC",
                    [payment.user_id]
                );

                let leftover = incomingAmount;
                const paidMonths = [];

                for (const row of userUnpaids) {
                    if (leftover <= 0) break;
                    const paidSoFar = row.amount_paid || 0;
                    const need = Math.max(0, requiredAmount - paidSoFar);

                    if (leftover >= need) {
                        await db.run(
                            "UPDATE payments SET status = 'paid', amount_paid = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND month_key = ?",
                            [requiredAmount, row.user_id, row.month_key]
                        );
                        leftover -= need;
                        paidMonths.push(row.month_key);
                    } else {
                        await db.run(
                            "UPDATE payments SET amount_paid = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND month_key = ?",
                            [paidSoFar + leftover, row.user_id, row.month_key]
                        );
                        leftover = 0;
                    }
                }

                const remainingUnpaids = await db.all(
                    "SELECT amount_paid FROM payments WHERE user_id = ? AND status = 'unpaid'",
                    [payment.user_id]
                );
                const totalRemaining = remainingUnpaids.reduce((sum, r) => sum + Math.max(0, requiredAmount - (r.amount_paid || 0)), 0);

                if (totalRemaining === 0) {
                    const monthsText = paidMonths.join(', ') || payment.month_key;
                    const successMsg = `XÁC NHẬN THANH TOÁN THÀNH CÔNG\n\nTháng: ${monthsText}\nĐã nhận: ${incomingAmount} VNĐ\n\nCảm ơn bạn đã thanh toán!`;
                    await bot.sendMessage(payment.user_id, successMsg);
                    await notifyAdmins(`User ${user ? user.name : payment.user_id} đã đóng ĐỦ tiền (${incomingAmount}đ) - Tháng ${monthsText}`);
                    await checkCompletionAndNotify(getCurrentMonthKey());
                } else {
                    const failMsg = `THÔNG BÁO CỘNG DỒN:\n\nHệ thống vừa nhận: ${incomingAmount} VNĐ\nCòn thiếu tổng cộng: ${totalRemaining} VNĐ\nVui lòng chuyển nốt số còn lại nhé!`;
                    await bot.sendMessage(payment.user_id, failMsg);
                    await notifyAdmins(`User ${user ? user.name : payment.user_id} đóng thiếu.\nVừa nhận: ${incomingAmount}đ\nCòn thiếu: ${totalRemaining}đ`);
                }

                return res.json({ success: true });
            }
        }

        return res.json({ success: true });

    } catch (error) {
        console.error(error);
        return res.json({ success: true });
    }
});

async function initMonthlyPayments() {
    const monthKey = getCurrentMonthKey();
    const users = await db.all("SELECT id FROM users WHERE status = 'active'");

    for (const user of users) {
        await db.run(`
            INSERT OR IGNORE INTO payments (user_id, month_key, status, amount_paid) 
            VALUES (?, ?, 'unpaid', 0)
        `, [user.id, monthKey]);
    }
}

async function sendBillToPendingUsers({ createNewMonth = true, isManual = false } = {}) {
    const monthKey = getCurrentMonthKey();
    const d = new Date();
    const monthStr = String(d.getMonth() + 1).padStart(2, '0');
    const yearStr = d.getFullYear();

    if (createNewMonth) {
        await initMonthlyPayments();
    }

    const configAmt = await db.get("SELECT value FROM config WHERE key = 'amount'");
    const requiredAmount = parseInt(configAmt ? configAmt.value : (process.env.DEFAULT_AMOUNT || '30000'));

    const unpaidUsers = await db.all(`
        SELECT u.id, u.name,
               SUM(? - COALESCE(p.amount_paid, 0)) AS total_remaining,
               MAX(substr(p.month_key, 4, 4) || substr(p.month_key, 1, 2)) AS latest_ym
        FROM users u
        JOIN payments p ON u.id = p.user_id
        WHERE p.status = 'unpaid' AND u.status = 'active'
        GROUP BY u.id, u.name
        HAVING total_remaining > 0
        ORDER BY u.joined_at ASC, u.id ASC
    `, [requiredAmount]);

    if (unpaidUsers.length === 0) {
        if (isManual) {
            notifyAdmins("Tất cả thành viên đều đã đóng đủ tiền hoặc chưa có ai nợ.");
        }
        return;
    }

    let successCount = 0;

    const configNotifyAdmin = await db.get("SELECT value FROM config WHERE key = 'notify_admin'");
    const shouldNotifyAdmin = configNotifyAdmin?.value === '1';

    for (const user of unpaidUsers) {
        if (isAdmin(user.id) && !shouldNotifyAdmin) continue;

        const latestYear = user.latest_ym.slice(0, 4);
        const latestMonth = user.latest_ym.slice(4, 6);
        const targetMonthKey = `${latestMonth}-${latestYear}`;
        const shortId = user.id.length > 6 ? user.id.slice(-6) : user.id;
        const transactionCode = `${TX_PREFIX}${latestMonth}${latestYear}${shortId}`;
        const remaining = user.total_remaining;

        await db.run("UPDATE payments SET transaction_code = ? WHERE user_id = ? AND month_key = ?", [transactionCode, user.id, targetMonthKey]);

        try {
            const encodedAccountName = encodeURIComponent(ACCOUNT_NAME);
            const encodedTransactionCode = encodeURIComponent(transactionCode);
            const dynamicQrUrl = `https://qr.sepay.vn/img?bank=${BANK_ID}&acc=${ACCOUNT_NO}&template=compact&amount=${remaining}&des=${encodedTransactionCode}`;

            let billCaption = `THÔNG BÁO THANH TOÁN (Tháng ${monthStr}/${yearStr})\n` +
                `Quét mã QR hoặc chuyển khoản theo thông tin bên dưới:\n\n` +
                `Ngân hàng: Ngân Hàng Quân Đội MBBank\n` +
                `Số tài khoản: ${ACCOUNT_NO}\n` +
                `Chủ tài khoản: ${ACCOUNT_NAME}\n` +
                `Số tiền: ${remaining} VNĐ\n` +
                `Nội dung: ${transactionCode}\n` +
                (paidSoFar > 0 ? `Đã đóng trước: ${paidSoFar} VNĐ\nCòn thiếu: ${remaining} VNĐ\n` : '') +
                `\nLưu ý: Bắt buộc chuyển đúng nội dung để hệ thống tự động gạch nợ.`;

            await bot.sendPhoto(user.id, dynamicQrUrl, { caption: billCaption });

            successCount++;

        } catch (error) {
            console.error(`Lỗi gửi cho ${user.name}: ${error.message}`);
            notifyAdmins( `Lỗi gửi bill cho ${user.name}: ${error.message}`);
        }
        await new Promise(r => setTimeout(r, 1000));
    }

    if (successCount > 0) {
        notifyAdmins( `Đã quét xong. Gửi bill thành công cho ${successCount} thành viên.`);
    } else {
        notifyAdmins( `Quét xong nhưng không gửi được bill nào.`);
    }
}

async function sendDailyReportToAdmin() {
    const monthKey = getCurrentMonthKey();
    await initMonthlyPayments();

    try {
        const list = await db.all(`
            SELECT u.name, u.id, p.status, p.amount_paid 
            FROM users u 
            LEFT JOIN payments p ON u.id = p.user_id AND p.month_key = ?
            WHERE u.status = 'active'
            ORDER BY u.joined_at ASC, u.id ASC
        `, [monthKey]);

        let paidCount = 0;
        let details = "";

        list.forEach((row, index) => {
            const isPaid = row.status === 'paid';
            if (isPaid) paidCount++;
            const statusText = isPaid ? "Đã nộp" : `Chưa nộp (Đã nộp: ${row.amount_paid || 0}đ)`;
            details += `[${index + 1}] ${row.name}\n    ID: ${row.id}\n    Tình trạng: ${statusText}\n\n`;
        });

        if (paidCount === list.length && list.length > 0) {
            return;
        }

        const today = new Date().toLocaleDateString('vi-VN');
        const report = `BÁO CÁO THU PHÍ NGÀY ${today}\n\nTháng: ${monthKey}\nTiến độ: ${paidCount}/${list.length} người đã đóng.\n\nCHI TIẾT THÀNH VIÊN:\n\n${details}`;

        notifyAdmins( report);

    } catch (e) {
        console.error("Lỗi gửi báo cáo:", e);
    }
}

async function broadcastMessage(messageContent) {
    const users = await db.all("SELECT * FROM users WHERE status = 'active'");
    let count = 0;
    for (const user of users) {
        try {
            await bot.sendMessage(user.id, `THÔNG BÁO TỪ ADMIN:\n\n${messageContent}`);
            count++;
        } catch (error) { }
        await new Promise(r => setTimeout(r, 500));
    }
    notifyAdmins( `Đã gửi thông báo thành công cho ${count} thành viên.`);
}

bot.onText(/\/dangky(.*)/, async (msg, match) => {
    const userId = String(msg.chat.id);
    const inputName = match[1] ? match[1].trim() : "";

    if (!inputName) {
        bot.sendMessage(userId, "Lỗi: Bạn chưa nhập tên hiển thị.\nVí dụ: /dangky Tên Của Bạn");
        return;
    }

    try {
        const user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);

        if (user) {
            if (user.status === 'active') {
                bot.sendMessage(userId, `Chào ${user.name}, bạn đã đăng ký rồi!`);
            } else {
                bot.sendMessage(userId, "Yêu cầu của bạn đang chờ duyệt.");
            }
        } else {
            await db.run('INSERT INTO users (id, name, status) VALUES (?, ?, ?)', [userId, inputName, 'pending']);
            bot.sendMessage(userId, `Đã ghi nhận tên: "${inputName}". Vui lòng chờ Admin xác nhận...`);
            notifyAdmins( `[YÊU CẦU MỚI]\nTên: ${inputName}\nID: ${userId}\n\nLệnh duyệt: /xacnhan ${userId}`);
        }
    } catch (e) {
        bot.sendMessage(userId, "Lỗi hệ thống.");
    }
});

bot.onText(/\/huy(?:\s+(.+))?/, async (msg, match) => {
    const userId = String(msg.chat.id);
    const targetInput = match[1] ? match[1].trim() : null;

    if (isAdmin(userId) && targetInput) {
        try {
            const user = await resolveActiveUser(targetInput);
            if (!user) {
                notifyAdmins( `Không tìm thấy thành viên với STT/ID: ${targetInput}`);
                return;
            }
            await db.run('DELETE FROM users WHERE id = ?', [user.id]);
            await db.run('DELETE FROM payments WHERE user_id = ?', [user.id]);
            notifyAdmins( `Đã xóa thành công thành viên: ${user.name} (${user.id})`);
        } catch (e) {
            notifyAdmins( "Lỗi database.");
        }
        return;
    }

    if (isAdmin(userId) && !targetInput) {
        notifyAdmins( "Admin dùng lệnh: /huy <STT hoặc ID> để xóa thành viên.");
        return;
    }

    try {
        const user = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
        if (!user) {
            bot.sendMessage(userId, "Bạn chưa đăng ký thành viên.");
            return;
        }
        await db.run('DELETE FROM users WHERE id = ?', [userId]);
        await db.run('DELETE FROM payments WHERE user_id = ?', [userId]);
        bot.sendMessage(userId, "Bạn đã hủy đăng ký thành công.");
        notifyAdmins( `Cảnh báo: Thành viên ${user.name} vừa hủy đăng ký.`);
    } catch (e) { }
});

bot.onText(/\/xacnhan (.+)/, async (msg, match) => {
    if (!isAdmin(msg.chat.id)) return;
    const targetId = match[1].trim();

    try {
        const result = await db.run("UPDATE users SET status = 'active' WHERE id = ?", [targetId]);
        if (result.changes > 0) {
            notifyAdmins( `Đã duyệt thành công ID: ${targetId}`);
            bot.sendMessage(targetId, "Tài khoản đã được duyệt!");
            await initMonthlyPayments();
        } else {
            notifyAdmins( "Không tìm thấy ID này.");
        }
    } catch (e) {
        notifyAdmins( "Lỗi Database.");
    }
});

bot.onText(/\/tinhtrang/, async (msg) => {
    if (!isAdmin(msg.chat.id)) return;
    await sendDailyReportToAdmin();
});

bot.onText(/\/dathanhtoan (.+)/, async (msg, match) => {
    if (!isAdmin(msg.chat.id)) return;
    const targetInput = match[1].trim();
    const monthKey = getCurrentMonthKey();

    try {
        const user = await resolveActiveUser(targetInput);
        if (!user) {
            notifyAdmins( `Không tìm thấy thành viên với STT/ID: ${targetInput}`);
            return;
        }

        const configAmt = await db.get("SELECT value FROM config WHERE key = 'amount'");
        const currentAmount = configAmt ? configAmt.value : '30000';

        await db.run("INSERT OR REPLACE INTO payments (user_id, month_key, status, amount_paid) VALUES (?, ?, 'paid', ?)", [user.id, monthKey, currentAmount]);
        notifyAdmins( `Đã set thủ công trạng thái ĐÃ ĐÓNG cho [${user.name}] (ID: ${user.id})`);
        bot.sendMessage(user.id, `Admin xác nhận bạn đã đóng tiền tháng ${monthKey}.`);
        await checkCompletionAndNotify(monthKey);
    } catch (e) {
        notifyAdmins( "Lỗi database.");
    }
});

bot.onText(/\/skipthangnay/, async (msg) => {
    if (!isAdmin(msg.chat.id)) return;
    const monthKey = getCurrentMonthKey();

    try {
        const configAmt = await db.get("SELECT value FROM config WHERE key = 'amount'");
        const currentAmount = configAmt ? configAmt.value : '30000';

        const users = await db.all("SELECT id FROM users WHERE status = 'active'");
        let count = 0;
        for (const user of users) {
            await db.run("INSERT OR REPLACE INTO payments (user_id, month_key, status, amount_paid) VALUES (?, ?, 'paid', ?)", [user.id, monthKey, currentAmount]);
            count++;
        }
        notifyAdmins( `Đã SKIP tháng ${monthKey}. Đã set ${count} thành viên thành ĐÃ ĐÓNG.`);
    } catch (e) {
        notifyAdmins( "Lỗi khi skip tháng.");
    }
});

bot.onText(/\/settien (.+)/, async (msg, match) => {
    if (!isAdmin(msg.chat.id)) return;
    const amount = match[1].trim();
    if (isNaN(amount)) return notifyAdmins( "Số tiền không hợp lệ.");

    await db.run("INSERT OR REPLACE INTO config (key, value) VALUES ('amount', ?)", [amount]);
    notifyAdmins( `Đã cập nhật số tiền thu hàng tháng thành: ${amount} VNĐ`);
});

bot.onText(/\/config/, async (msg) => {
    if (!isAdmin(msg.chat.id)) return;

    const day = await db.get("SELECT value FROM config WHERE key = 'payment_day'");
    const amt = await db.get("SELECT value FROM config WHERE key = 'amount'");
    const users = await db.get("SELECT count(*) as count FROM users WHERE status = 'active'");

    const info = `CẤU HÌNH HỆ THỐNG:\n
Ngày thu tiền: ${day ? day.value : 'Chưa set'}
Số tiền thu: ${amt ? amt.value : process.env.DEFAULT_AMOUNT} VNĐ
Tổng thành viên: ${users.count}
Ngân hàng: ${BANK_ID} - ${ACCOUNT_NO}
Sepay Token: ${process.env.SEPAY_API_TOKEN ? 'Đã cài đặt' : 'Chưa có'}`;

    notifyAdmins( info);
});

bot.onText(/\/thongbaodongtien/, async (msg) => {
    if (!isAdmin(msg.chat.id)) return;
    notifyAdmins( "Đang quét và gửi thông báo đòi nợ...");
    await sendBillToPendingUsers({ createNewMonth: true, isManual: true });
});

bot.onText(/\/chonngay (.+)/, async (msg, match) => {
    if (!isAdmin(msg.chat.id)) return;
    const day = parseInt(match[1].trim());

    if (isNaN(day) || day < 1 || day > 28) {
        notifyAdmins( "Ngày không hợp lệ.");
        return;
    }
    await db.run("INSERT OR REPLACE INTO config (key, value) VALUES ('payment_day', ?)", [String(day)]);
    notifyAdmins( `Đã cập nhật ngày thu tiền tự động: Ngày ${day} hàng tháng.`);
});

bot.onText(/\/thongbao (.+)/, async (msg, match) => {
    if (!isAdmin(msg.chat.id)) return;
    const content = match[1].trim();
    notifyAdmins( `Đang gửi thông báo tới tất cả thành viên...`);
    await broadcastMessage(content);
});

bot.onText(/\/nhantin (\S+) (.+)/, async (msg, match) => {
    if (!isAdmin(msg.chat.id)) return;
    const targetInput = match[1].trim();
    const messageContent = match[2].trim();

    try {
        const user = await resolveActiveUser(targetInput);
        if (!user) {
            notifyAdmins( `Không tìm thấy thành viên với STT/ID: ${targetInput}`);
            return;
        }

        await bot.sendMessage(user.id, `ADMIN NHẮN:\n${messageContent}`);
        notifyAdmins( `Đã gửi tin nhắn cho [${user.name}] (ID: ${user.id})`);
    } catch (e) {
        notifyAdmins( `Lỗi: Không thể gửi tin cho user ${targetInput}.`);
    }
});

bot.onText(/\/id/, (msg) => {
    bot.sendMessage(msg.chat.id, `ID của bạn: ${msg.chat.id}`);
});

bot.onText(/\/help/, (msg) => {
    const userId = String(msg.chat.id);
    if (isAdmin(userId)) {
        bot.sendMessage(userId, `MENU ADMIN:
/test: Test gửi QR cho Admin
/xacnhan <ID> : Duyệt User
/huy <STT hoặc ID> : Xóa thành viên
/tinhtrang : Xem báo cáo chi tiết kèm STT [1], [2]...
/dathanhtoan <STT hoặc ID> : Set đã đóng tay
/nhantin <STT hoặc ID> <ND> : Nhắn riêng
/skipthangnay : Miễn phí tháng này
/settien <số tiền> : Chỉnh tiền
/config : Xem cấu hình
/thongbaodongtien : Đòi nợ thủ công
/chonngay <1-28> : Set ngày tự động
/batthongbaoadmin : Bật/tắt gửi QR cho Admin
/thongbao <nd> : Gửi tin toàn bộ`);
    } else {
        bot.sendMessage(userId, `MENU USER:
/dangky <Tên> : Đăng ký tham gia
/huy : Hủy đăng ký
/id : Xem ID
/help : Xem trợ giúp`);
    }
});

bot.onText(/\/test/, async (msg) => {
    const userId = String(msg.chat.id);
    if (!isAdmin(userId)) return;

    bot.sendMessage(userId, "Đang test bắn link QR...");

    const cleanMonthKey = getCleanMonthKey();
    const d = new Date();
    const monthStr = String(d.getMonth() + 1).padStart(2, '0');
    const yearStr = d.getFullYear();

    try {
        const configAmt = await db.get("SELECT value FROM config WHERE key = 'amount'");
        const currentAmount = configAmt ? configAmt.value : (process.env.DEFAULT_AMOUNT || '30000');
        const remaining = parseInt(currentAmount);

        const transactionCode = `${TX_PREFIX}${cleanMonthKey}TEST`;
        activeTest = { code: transactionCode, chatId: userId, amount: remaining };
        const encodedAccountName = encodeURIComponent(ACCOUNT_NAME);
        const encodedTransactionCode = encodeURIComponent(transactionCode);
        const dynamicQrUrl = `https://qr.sepay.vn/img?bank=${BANK_ID}&acc=${ACCOUNT_NO}&template=compact&amount=${remaining}&des=${encodedTransactionCode}`;

        let testCaption = `[BẢN TEST] THÔNG BÁO THANH TOÁN (Tháng ${monthStr}/${yearStr})\n` +
            `Quét mã QR hoặc chuyển khoản theo thông tin bên dưới:\n\n` +
            `Ngân hàng: Ngân Hàng Quân Đội MBBank\n` +
            `Số tài khoản: ${ACCOUNT_NO}\n` +
            `Chủ tài khoản: ${ACCOUNT_NAME}\n` +
            `Số tiền: ${remaining} VNĐ\n` +
            `Nội dung: ${transactionCode}\n\n` +
            `Lưu ý: Bắt buộc chuyển đúng nội dung để hệ thống tự động xác nhận.`;

        await bot.sendPhoto(userId, dynamicQrUrl, { caption: testCaption });
        bot.sendMessage(userId, "Test thành công!");
    } catch (error) {
        console.error("Lỗi test:", error);
        bot.sendMessage(userId, `Lỗi test: ${error.message}`);
    }
});

cron.schedule('0 9 * * *', async () => {
    try {
        const result = await db.get("SELECT value FROM config WHERE key = 'payment_day'");
        const paymentDay = result ? parseInt(result.value) : 1;
        const today = new Date();
        const currentDay = today.getDate();

        if (currentDay >= paymentDay) {
            console.log("Kiểm tra thanh toán định kỳ...");
            await sendBillToPendingUsers({ createNewMonth: true, isManual: false });
            await sendDailyReportToAdmin();
        } else {
            const hasOldUnpaid = await db.get("SELECT 1 FROM payments WHERE status = 'unpaid' LIMIT 1");
            if (hasOldUnpaid) {
                console.log("Nhắc nợ quá hạn từ tháng trước...");
                await sendBillToPendingUsers({ createNewMonth: false, isManual: false });
                await sendDailyReportToAdmin();
            }
        }
    } catch (e) {
        console.error(e);
    }
}, {
    scheduled: true,
    timezone: "Asia/Ho_Chi_Minh"
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
    console.log(`Server đang chạy tại port ${port}`);
});
