# Z-Payment-Bot

Bot Zalo (Zapps) hỗ trợ nhắc đóng tiền định kỳ hàng tháng và tự động xác nhận thanh toán qua SePay Webhook.

## Tính năng chính
- Hỗ trợ **nhiều Admin** thông qua biến môi trường `ADMIN_ID` (ngăn cách bằng dấu phẩy `,`).
- Tùy chỉnh tiền tố mã giao dịch qua `TX_PREFIX` (mặc định `YTPF`) để chạy nhiều bot chung 1 tài khoản SePay.
- Tự động tạo QR VietQR theo tháng và gửi nhắc nợ cho thành viên chưa đóng.
- Nhận webhook từ SePay (`/sw`) để tự động đối soát mã giao dịch và cập nhật trạng thái đã đóng.
- Lệnh `/test` tạo QR kiểm tra và tự động bắt webhook SePay báo kết quả về Admin.
- Lệnh `/batthongbaoadmin` bật/tắt gửi QR nhắc nợ cho Admin (mặc định tắt).
- Lưu trữ dữ liệu bằng SQLite (`./data/database.sqlite`).

## Biến môi trường (`.env` / Docker / Coolify)
| Biến | Mô tả | Ví dụ |
| :--- | :--- | :--- |
| `ZAPPS_TOKEN` | Token bot lấy từ Zapps Bot Creator | `123456:abc...` |
| `BASE_API` | Endpoint API của Zapps | `https://bot-api.zapps.me` |
| `ADMIN_ID` | Danh sách ID Admin, cách nhau bởi dấu `,` | `id1,id2` |
| `BANK_ID` | Mã ngân hàng (VietQR) | `970422` |
| `ACCOUNT_NO` | Số tài khoản nhận tiền | `200010000` |
| `ACCOUNT_NAME` | Tên chủ tài khoản | `NGUYEN VAN A` |
| `DEFAULT_AMOUNT` | Số tiền mặc định mỗi tháng (VNĐ) | `30000` |
| `MEMO` | Tên gói dịch vụ / nội dung hiển thị | `Subscription Plan` |
| `TX_PREFIX` | Tiền tố mã giao dịch (mặc định `YTPF`) | `YTPF` |
| `PORT` | Port chạy Express server | `8495` |
| `SEPAY_API_TOKEN` | Token xác thực webhook SePay | `your_sepay_token` |

## Webhook Endpoints
- **Zapps Bot Webhook:** `POST /webhook/receive`
- **SePay Webhook:** `POST /sw` (Header `Authorization: Apikey <SEPAY_API_TOKEN>`)

## Lệnh cơ bản
- Thành viên: `/dangky <tên>`, `/huy`
- Admin: `/xacnhan <id>`, `/huy <stt|id>`, `/setpaid <stt|id>`, `/skip`, `/setamount <số_tiền>`, `/setday <ngày>`, `/check`, `/info`, `/sendall <nội_dung>`, `/batthongbaoadmin`, `/test`
