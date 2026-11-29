# Google Pro Renew Noti (Zalo Payment Bot)

Bot Zalo (Zapps) nhắc đóng tiền định kỳ hàng tháng và tự động xác nhận thanh toán qua SePay Webhook.

## Tính năng chính
- Hỗ trợ **nhiều Admin** thông qua biến môi trường `ADMIN_ID` (ngăn cách bằng dấu phẩy `,`).
- Tự động tạo QR thanh toán theo tháng và gửi nhắc nợ cho thành viên chưa đóng.
- Nhận webhook từ SePay để tự động đối soát mã giao dịch và cập nhật trạng thái đã đóng.
- Lưu trữ dữ liệu bằng SQLite (`./data/database.sqlite`).

## Biến môi trường (`.env` / Coolify)
| Biến | Mô tả | Ví dụ |
| :--- | :--- | :--- |
| `ZAPPS_TOKEN` | Token bot lấy từ Zapps Bot Creator | `123456:abc...` |
| `BASE_API` | Endpoint API của Zapps | `https://bot-api.zapps.me` |
| `ADMIN_ID` | Danh sách ID Admin, cách nhau bởi dấu `,` | `id1,id2` |
| `BANK_ID` | Mã ngân hàng (VietQR) | `970422` |
| `ACCOUNT_NO` | Số tài khoản nhận tiền | `200010000` |
| `ACCOUNT_NAME` | Tên chủ tài khoản | `NGUYEN VAN A` |
| `DEFAULT_AMOUNT` | Số tiền mặc định mỗi tháng (VNĐ) | `30000` |
| `MEMO` | Nội dung / tên gói dịch vụ | `Google Pro` |
| `PORT` | Port chạy Express server | `8495` |
| `SEPAY_API_TOKEN` | Token xác thực webhook SePay | `your_sepay_token` |

## Deploy lên Coolify
1. Nối Coolify với repo GitHub private này.
2. Điền đầy đủ các biến môi trường ở bảng trên vào mục **Environment Variables**.
3. Mount Persistent Volume vào `/app/data` để giữ dữ liệu SQLite khi redeploy.
4. Trỏ Webhook của **Zapps Bot** và **SePay** về domain Coolify của app.

## Lệnh cơ bản
- Thành viên: `/dangky <tên>` để đăng ký vào danh sách đóng tiền.
- Admin: `/xacnhan <id>`, `/huy <stt|id>`, `/setpaid <stt|id>`, `/skip`, `/setamount <số_tiền>`, `/setday <ngày>`, `/check`, `/info`, `/sendall <nội_dung>`.
