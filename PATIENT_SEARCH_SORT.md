# Search/sort danh sách bệnh nhân

Suite: `tests/integration/patients/search-sort.integration.js`.

```powershell
npm ci
npm run test:patients
```

Runner dùng cấu hình `.env.test`, adapter và reporter chung của repo. Backend phải cung cấp `GET/POST /api/v1/doctor/patients`, `POST /api/auth/signup` và `POST /api/auth/login`. Đây là 36 ca hồi quy bổ sung (`W2-PSORT-01` đến `W2-PSORT-36`), không phải 36 ID lấy từ workbook gốc.

## Setup và cleanup

Trước request HTTP đầu tiên, adapter phải xác nhận đúng database test qua `assertTestDatabase`. Suite chỉ cần bốn method đã có trong hợp đồng: `assertTestDatabase`, `getRoleIds`, `promoteUser`, `deleteUser`. Có thể dùng HTTP bridge của repo nếu backend đã triển khai bốn hook đó. Không cần triển khai hook mới dành riêng cho suite này.

Suite đăng ký bốn tài khoản qua API, nâng quyền admin/doctor/nurse bằng adapter, rồi đăng nhập lấy token thật. Tạo 15 bệnh nhân qua API doctor với tên có tiền tố riêng từng lần chạy, số điện thoại, giới tính và ngày sinh kiểm soát được. Có hai tên trùng nhau để kiểm tra thứ tự ID khi bằng giá trị sort. Adapter `deleteUser` phải dọn cả tài khoản và hồ sơ bệnh nhân liên quan theo đúng số điện thoại truyền vào. Cleanup được thực hiện trong `afterAll`, kể cả khi setup hoặc test thất bại; không reset/truncate DB.

Các request danh sách không từ khóa đọc toàn bộ kết quả để kiểm tra sort toàn cục và thứ tự qua các trang. Dùng database test nhỏ, tối đa 200 bệnh nhân; suite dừng kiểm tra đó khi vượt giới hạn, tránh tải dữ liệu lớn ngoài dự kiến. Không chạy cùng lúc với tiến trình khác đang thêm/xóa dữ liệu bệnh nhân trong database đó.

## Ma trận 36 ca

| ID | Nội dung |
| --- | --- |
| 01 | Schema bản ghi, tổng kết quả và quyền bác sĩ |
| 02–05 | Không dấu/hoa thường, `đ/d`, Unicode tổ hợp, đảo hai chữ khi gõ tên |
| 06–08 | Điện thoại đầy đủ, có khoảng trắng và khớp tiền tố |
| 09–11 | Không có kết quả, chỉ dấu câu, từ khóa trắng |
| 12–13 | Thứ tự ID mặc định; relevance trước giới hạn trang |
| 14–17 | Sort tên/điện thoại tăng/giảm khi có từ khóa; tie-break theo ID |
| 18–21 | Cùng các sort trên khi không có từ khóa, kiểm tra trên toàn bộ trang |
| 22–24 | Không lặp/mất dữ liệu qua trang; trang 2 giữ thứ tự; trang vượt phạm vi giữ total |
| 25–29 | Kết hợp search/sort với giới tính, khoảng năm sinh và một đầu năm |
| 30–31 | Từ chối trường sort/chiều sort không hỗ trợ |
| 32–36 | Không đăng nhập, patient/nurse bị chặn, admin được phép, token malformed |

Hợp đồng được đối chiếu với Mayday `feat/search-sort` commit `e641e1e`:

- `sort_by`: `full_name` hoặc `phone`; `sort_dir`: `asc` hoặc `desc`.
- Tên sort theo tiếng Việt; khi giá trị bằng nhau, ID bệnh nhân tăng dần cho cả hai chiều.
- Khi không chọn sort, search ưu tiên độ khớp; không có từ khóa dùng ID tăng dần.
- Chỉ có `min_year` hoặc `max_year` được hiểu là đúng năm đó.
- `total_records` là tổng sau lọc, không phải kích thước trang.
- Tham số sort sai: HTTP 400/code `1004`; thiếu/token sai: HTTP 401/code `9998`; không có quyền: HTTP 403/code `1009`.

Không thay expected để chấp nhận lỗi backend. Ví dụ token bị từ chối HTTP 401 nhưng thiếu JSON `code` vẫn là fail ở case 36. Các phần khác của suite vẫn chạy để tách lỗi auth envelope khỏi search/sort.

Reporter chung xuất `report.html`, `test-summary.csv` và `raw-result.json` dưới `reports/<target>/<timestamp>/`. Giữ nguyên 1.728 ca Week 1–10; lệnh `npm test` tự nhận thêm suite này.

## Kết quả chạy ngày 27/12/2026

Đã chạy `npm run test:patients` trên backend commit `e641e1e` với PostgreSQL 18 riêng: **35 pass, 1 fail, 0 skip**. Các ca 01–35 qua. Case 36 nhận HTTP 401 nhưng body không có `code`, khác envelope lỗi `9998` mong đợi; đây là lỗi phản hồi auth của backend, không phải lỗi thứ tự search/sort. Không sửa expected hoặc đánh dấu skip cho ca này.

Đã xác nhận cleanup: không còn người/tài khoản thuộc lần chạy suite; bốn tài khoản seed ban đầu vẫn còn. Chỉ suite mới được thực thi; 1.728 ca cũ được giữ nguyên, chưa chạy lại trong lần bổ sung này.
