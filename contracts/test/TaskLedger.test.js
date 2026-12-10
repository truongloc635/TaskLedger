// Test contract TaskLedger (gói M03).
// Chạy: npm test -w contracts (Hardhat tự dựng một chain trong bộ nhớ, không cần node chạy sẵn).
const { expect } = require('chai');
const { ethers } = require('hardhat');
const { loadFixture, time } = require('@nomicfoundation/hardhat-network-helpers');
// anyValue: "trường này giá trị gì cũng được". Dùng cho trường thời gian `at` trong withArgs,
// vì lúc viết withArgs giao dịch đã gửi đi, không đoán trước chắc chắn được thời gian của block.
// Test "at bằng thời gian của block" bên dưới kiểm riêng trường này.
const { anyValue } = require('@nomicfoundation/hardhat-chai-matchers/withArgs');

// Số thứ tự enum trong TaskLedger.sol. Viết ra tên để test đọc được ("Status.Submitted")
// thay vì số trần ("3"). Thứ tự phải khớp contract và shared/src/constants.js.
const Role = { None: 0, Leader: 1, Staff: 2 };
const Status = { None: 0, Assigned: 1, InProgress: 2, Submitted: 3, Completed: 4, Cancelled: 5 };
const Action = { Create: 0, Accept: 1, Feedback: 2, Submit: 3, Rework: 4, Complete: 5, Cancel: 6 };

const ZERO_HASH = ethers.ZeroHash;
// Hash giả cho test: contract không quan tâm hash tính từ đâu, chỉ lưu và phát lại đúng giá trị.
const FORM_HASH = ethers.id('form giao mẫu');
const SUBMISSION_HASH = ethers.id('bài nộp mẫu');
const CHAT_DIGEST = ethers.id('dấu vân tay chat mẫu');
const ONE_DAY_SECONDS = 24 * 60 * 60;

// Dựng sẵn một contract đã đăng ký ví, dùng chung cho mọi test.
// loadFixture chạy hàm này một lần rồi chụp lại trạng thái chain; các test sau quay về ảnh chụp
// đó, nên test nào cũng bắt đầu sạch mà không phải deploy lại (nhanh hơn nhiều).
async function deployWithMembersFixture() {
  const [registrar, leader, submitter, otherStaff, stranger] = await ethers.getSigners();
  const ledger = await (await ethers.getContractFactory('TaskLedger')).deploy();

  await ledger.setMember(leader.address, Role.Leader, 3);
  await ledger.setMember(submitter.address, Role.Staff, 3);
  await ledger.setMember(otherStaff.address, Role.Staff, 2);

  return { ledger, registrar, leader, submitter, otherStaff, stranger };
}

// Tạo nhiệm vụ mặc định: cấp Mật (1), hai thành viên, người nộp là submitter, hạn 1 ngày.
// Trả về taskId đọc từ sự kiện, không đoán, để test vẫn đúng khi đã có nhiệm vụ khác trước đó.
async function createDefaultTask({ ledger, leader, submitter, otherStaff }) {
  const deadline = (await time.latest()) + ONE_DAY_SECONDS;
  const transaction = await ledger
    .connect(leader)
    .createTask(FORM_HASH, 1, [submitter.address, otherStaff.address], submitter.address, deadline);
  const receipt = await transaction.wait();
  const createEvent = receipt.logs.map(log => ledger.interface.parseLog(log)).find(Boolean);
  return { taskId: createEvent.args.taskId, deadline };
}

describe('TaskLedger: đăng ký ví', () => {
  it('registrar là tài khoản deploy, nextTaskId bắt đầu từ 1', async () => {
    const { ledger, registrar } = await loadFixture(deployWithMembersFixture);
    expect(await ledger.registrar()).to.equal(registrar.address);
    expect(await ledger.nextTaskId()).to.equal(1n);
  });

  it('registrar đăng ký được ví và phát MemberSet', async () => {
    const { ledger, stranger } = await loadFixture(deployWithMembersFixture);
    await expect(ledger.setMember(stranger.address, Role.Leader, 3))
      .to.emit(ledger, 'MemberSet')
      .withArgs(stranger.address, Role.Leader, 3);
    expect(await ledger.roleOf(stranger.address)).to.equal(Role.Leader);
  });

  it('người khác gọi setMember bị revert NotRegistrar', async () => {
    const { ledger, stranger, submitter } = await loadFixture(deployWithMembersFixture);
    await expect(
      ledger.connect(stranger).setMember(submitter.address, Role.Staff, 1),
    ).to.be.revertedWithCustomError(ledger, 'NotRegistrar');
  });

  it('cấp mật ngoài 1 đến 3 bị revert BadClearance', async () => {
    const { ledger, stranger } = await loadFixture(deployWithMembersFixture);
    await expect(ledger.setMember(stranger.address, Role.Staff, 4)).to.be.revertedWithCustomError(
      ledger,
      'BadClearance',
    );
    // Cấp 0 chỉ hợp lệ khi thu hồi (role None). Đăng ký Nhân viên cấp 0 thì bị chặn, nếu không
    // sẽ có một Nhân viên "đang hoạt động" mà không đọc được nhiệm vụ nào, trông như lỗi dữ liệu.
    await expect(ledger.setMember(stranger.address, Role.Leader, 0)).to.be.revertedWithCustomError(
      ledger,
      'BadClearance',
    );
  });
});

describe('TaskLedger: đường đi chính T1 -> T2 -> T4 -> T6', () => {
  it('T1 createTask lưu nhiệm vụ id 1 và phát TaskEvent(Create, formHash)', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, leader, submitter, otherStaff } = accounts;

    const { taskId, deadline } = await createDefaultTask(accounts);

    expect(taskId).to.equal(1n);
    expect(await ledger.nextTaskId()).to.equal(2n);

    const savedTask = await ledger.tasks(taskId);
    expect(savedTask.leader).to.equal(leader.address);
    expect(savedTask.submitter).to.equal(submitter.address);
    expect(savedTask.classification).to.equal(1n);
    expect(savedTask.status).to.equal(Status.Assigned);
    expect(savedTask.deadline).to.equal(BigInt(deadline));
    expect(savedTask.formHash).to.equal(FORM_HASH);
    expect(await ledger.isMember(taskId, submitter.address)).to.equal(true);
    expect(await ledger.isMember(taskId, otherStaff.address)).to.equal(true);
    expect(await ledger.isMember(taskId, leader.address)).to.equal(false);
  });

  it('createTask phát đúng sự kiện Create kèm formHash', async () => {
    const { ledger, leader, submitter } = await loadFixture(deployWithMembersFixture);
    const deadline = (await time.latest()) + ONE_DAY_SECONDS;

    await expect(
      ledger.connect(leader).createTask(FORM_HASH, 1, [submitter.address], submitter.address, deadline),
    )
      .to.emit(ledger, 'TaskEvent')
      .withArgs(1n, Action.Create, leader.address, FORM_HASH, anyValue);
  });

  it('đi hết T2 nhận, T4 nộp, T6 hoàn thành; mỗi bước phát đúng sự kiện và dataHash', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, leader, submitter } = accounts;
    const { taskId } = await createDefaultTask(accounts);

    // T2: nhận việc không kèm dữ liệu nên dataHash bằng 0.
    await expect(ledger.connect(submitter).accept(taskId))
      .to.emit(ledger, 'TaskEvent')
      .withArgs(taskId, Action.Accept, submitter.address, ZERO_HASH, anyValue);
    expect((await ledger.tasks(taskId)).status).to.equal(Status.InProgress);

    // T4: nộp bài, chain nhớ hash bài nộp mới nhất.
    await expect(ledger.connect(submitter).submit(taskId, SUBMISSION_HASH))
      .to.emit(ledger, 'TaskEvent')
      .withArgs(taskId, Action.Submit, submitter.address, SUBMISSION_HASH, anyValue);
    const submittedTask = await ledger.tasks(taskId);
    expect(submittedTask.status).to.equal(Status.Submitted);
    expect(submittedTask.lastSubmissionHash).to.equal(SUBMISSION_HASH);

    // T6: Lãnh đạo hoàn thành, ghi dấu vân tay chat.
    await expect(ledger.connect(leader).complete(taskId, CHAT_DIGEST))
      .to.emit(ledger, 'TaskEvent')
      .withArgs(taskId, Action.Complete, leader.address, CHAT_DIGEST, anyValue);
    expect((await ledger.tasks(taskId)).status).to.equal(Status.Completed);
  });

  it('at trong TaskEvent bằng thời gian của block chứa giao dịch', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, submitter } = accounts;
    const { taskId } = await createDefaultTask(accounts);

    const receipt = await (await ledger.connect(submitter).accept(taskId)).wait();
    const acceptEvent = ledger.interface.parseLog(receipt.logs[0]);
    const block = await ethers.provider.getBlock(receipt.blockNumber);
    // Server (M04) dùng `at` làm thời điểm đổi trạng thái, nên phải là giờ của chain,
    // không phải giờ máy ai đó tự khai.
    // Đọc bằng getValue('at') chứ không dùng args.at: kết quả của ethers là một mảng, mà mảng
    // có sẵn hàm .at(), nên args.at trả về hàm đó chứ không phải trường `at` của sự kiện.
    expect(acceptEvent.args.getValue('at')).to.equal(BigInt(block.timestamp));
  });

  it('sai người gọi: thành viên không phải người nộp thì không nhận được, người nộp không tự hoàn thành được', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, submitter, otherStaff } = accounts;
    const { taskId } = await createDefaultTask(accounts);

    await expect(ledger.connect(otherStaff).accept(taskId)).to.be.revertedWithCustomError(
      ledger,
      'NotSubmitter',
    );

    await ledger.connect(submitter).accept(taskId);
    await ledger.connect(submitter).submit(taskId, SUBMISSION_HASH);
    await expect(ledger.connect(submitter).complete(taskId, CHAT_DIGEST)).to.be.revertedWithCustomError(
      ledger,
      'NotLeader',
    );
  });

  it('sai trạng thái: chưa nhận thì chưa nộp được, chưa nộp thì chưa hoàn thành được', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, leader, submitter } = accounts;
    const { taskId } = await createDefaultTask(accounts);

    await expect(ledger.connect(submitter).submit(taskId, SUBMISSION_HASH)).to.be.revertedWithCustomError(
      ledger,
      'BadStatus',
    );
    await expect(ledger.connect(leader).complete(taskId, CHAT_DIGEST)).to.be.revertedWithCustomError(
      ledger,
      'BadStatus',
    );

    await ledger.connect(submitter).accept(taskId);
    // Nhận hai lần cũng bị chặn: nhiệm vụ đã ở InProgress.
    await expect(ledger.connect(submitter).accept(taskId)).to.be.revertedWithCustomError(ledger, 'BadStatus');
  });
});

describe('TaskLedger: createTask kiểm đủ điều kiện (M03-R04)', () => {
  // Gọi createTask với bộ tham số hợp lệ, test nào cần sai chỗ nào thì ghi đè đúng chỗ đó.
  // Nhờ vậy mỗi test chỉ sai MỘT điều kiện, revert chắc chắn do đúng điều kiện đang kiểm.
  async function callCreateTask(accounts, overrides = {}) {
    const { ledger, leader, submitter, otherStaff } = accounts;
    const validArguments = {
      caller: leader,
      classification: 1,
      members: [submitter.address, otherStaff.address],
      submitterAddress: submitter.address,
      deadline: (await time.latest()) + ONE_DAY_SECONDS,
    };
    const finalArguments = { ...validArguments, ...overrides };
    return ledger
      .connect(finalArguments.caller)
      .createTask(
        FORM_HASH,
        finalArguments.classification,
        finalArguments.members,
        finalArguments.submitterAddress,
        finalArguments.deadline,
      );
  }

  // Đăng ký thêm `count` ví Nhân viên cấp mật 3, dùng cho test giới hạn 10 thành viên.
  // Lấy từ tài khoản Hardhat số 10 trở đi để không đụng các ví đã dùng trong fixture.
  async function registerExtraStaff(ledger, count) {
    const allSigners = await ethers.getSigners();
    const extraStaff = allSigners.slice(10, 10 + count);
    for (const staffSigner of extraStaff) {
      await ledger.setMember(staffSigner.address, Role.Staff, 3);
    }
    return extraStaff.map(staffSigner => staffSigner.address);
  }

  it('người gọi không phải Lãnh đạo (Nhân viên, ví chưa đăng ký) bị revert NotLeader', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, submitter, stranger } = accounts;
    await expect(callCreateTask(accounts, { caller: submitter })).to.be.revertedWithCustomError(
      ledger,
      'NotLeader',
    );
    await expect(callCreateTask(accounts, { caller: stranger })).to.be.revertedWithCustomError(
      ledger,
      'NotLeader',
    );
  });

  it('classification ngoài 1 đến 3 bị revert BadClearance', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger } = accounts;
    await expect(callCreateTask(accounts, { classification: 0 })).to.be.revertedWithCustomError(
      ledger,
      'BadClearance',
    );
    await expect(callCreateTask(accounts, { classification: 4 })).to.be.revertedWithCustomError(
      ledger,
      'BadClearance',
    );
  });

  it('Lãnh đạo giao nhiệm vụ mật hơn cấp mật của mình bị revert ClearanceTooLow', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, stranger } = accounts;
    // Biến stranger thành Lãnh đạo cấp Tối mật (2), rồi cho giao nhiệm vụ Tuyệt mật (3).
    await ledger.setMember(stranger.address, Role.Leader, 2);
    await expect(
      callCreateTask(accounts, {
        caller: stranger,
        classification: 3,
        members: [accounts.submitter.address],
      }),
    ).to.be.revertedWithCustomError(ledger, 'ClearanceTooLow');
  });

  it('hạn chót bằng hoặc trước thời điểm hiện tại bị revert BadDeadline', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger } = accounts;
    // Block kế tiếp có thời gian >= latest + 1, nên deadline = latest là "đã qua".
    const now = await time.latest();
    await expect(callCreateTask(accounts, { deadline: now })).to.be.revertedWithCustomError(
      ledger,
      'BadDeadline',
    );
    await expect(callCreateTask(accounts, { deadline: now - ONE_DAY_SECONDS })).to.be.revertedWithCustomError(
      ledger,
      'BadDeadline',
    );
  });

  it('không có thành viên nào bị revert BadMembers', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    await expect(callCreateTask(accounts, { members: [] })).to.be.revertedWithCustomError(
      accounts.ledger,
      'BadMembers',
    );
  });

  it('đúng 10 thành viên thì được, 11 thành viên bị revert BadMembers', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, submitter } = accounts;
    const extraStaffAddresses = await registerExtraStaff(ledger, 10);

    const tenMembers = [submitter.address, ...extraStaffAddresses.slice(0, 9)];
    await expect(callCreateTask(accounts, { members: tenMembers })).to.emit(ledger, 'TaskEvent');

    const elevenMembers = [submitter.address, ...extraStaffAddresses];
    await expect(callCreateTask(accounts, { members: elevenMembers })).to.be.revertedWithCustomError(
      ledger,
      'BadMembers',
    );
  });

  it('một ví xuất hiện hai lần trong danh sách bị revert BadMembers', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, submitter, otherStaff } = accounts;
    await expect(
      callCreateTask(accounts, { members: [submitter.address, otherStaff.address, submitter.address] }),
    ).to.be.revertedWithCustomError(ledger, 'BadMembers');
  });

  it('thành viên là Lãnh đạo hoặc ví chưa đăng ký bị revert BadMembers', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, leader, submitter, stranger } = accounts;
    await expect(
      callCreateTask(accounts, { members: [submitter.address, leader.address] }),
    ).to.be.revertedWithCustomError(ledger, 'BadMembers');
    await expect(
      callCreateTask(accounts, { members: [submitter.address, stranger.address] }),
    ).to.be.revertedWithCustomError(ledger, 'BadMembers');
  });

  it('thành viên có cấp mật thấp hơn nhiệm vụ bị revert ClearanceTooLow', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    // otherStaff chỉ có cấp Tối mật (2), nhiệm vụ là Tuyệt mật (3).
    await expect(callCreateTask(accounts, { classification: 3 })).to.be.revertedWithCustomError(
      accounts.ledger,
      'ClearanceTooLow',
    );
  });

  it('người nộp không nằm trong danh sách thành viên bị revert BadMembers', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, submitter, otherStaff } = accounts;
    await expect(
      callCreateTask(accounts, { members: [otherStaff.address], submitterAddress: submitter.address }),
    ).to.be.revertedWithCustomError(ledger, 'BadMembers');
  });

  it('giao dịch bị revert không làm mất số thứ tự: nhiệm vụ hợp lệ kế tiếp vẫn có id 1', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger } = accounts;
    await expect(callCreateTask(accounts, { members: [] })).to.be.reverted;

    expect(await ledger.nextTaskId()).to.equal(1n);
    const { taskId } = await createDefaultTask(accounts);
    expect(taskId).to.equal(1n);
  });
});

// Đưa nhiệm vụ vừa tạo (Assigned) tới trạng thái cần test bằng cách đi đúng đường hợp lệ,
// không sửa thẳng storage, để test luôn phản ánh đúng những gì người dùng làm được.
async function moveTaskTo(accounts, taskId, targetStatus) {
  const { ledger, submitter } = accounts;
  if (targetStatus === Status.Assigned) return;
  await ledger.connect(submitter).accept(taskId);
  if (targetStatus === Status.InProgress) return;
  await ledger.connect(submitter).submit(taskId, SUBMISSION_HASH);
}

const REASON_HASH = ethers.id('lý do mẫu');
const SECOND_SUBMISSION_HASH = ethers.id('bài nộp lần 2');

describe('TaskLedger: T3 báo không thực hiện được', () => {
  it('thành viên báo khi Assigned và khi InProgress: phát Feedback kèm reasonHash, trạng thái giữ nguyên', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, submitter, otherStaff } = accounts;
    const { taskId } = await createDefaultTask(accounts);

    // Người nộp báo lúc chưa nhận.
    await expect(ledger.connect(submitter).reportCannotDo(taskId, REASON_HASH))
      .to.emit(ledger, 'TaskEvent')
      .withArgs(taskId, Action.Feedback, submitter.address, REASON_HASH, anyValue);
    expect((await ledger.tasks(taskId)).status).to.equal(Status.Assigned);

    // Thành viên khác (không phải người nộp) báo lúc đang làm.
    await moveTaskTo(accounts, taskId, Status.InProgress);
    await expect(ledger.connect(otherStaff).reportCannotDo(taskId, REASON_HASH))
      .to.emit(ledger, 'TaskEvent')
      .withArgs(taskId, Action.Feedback, otherStaff.address, REASON_HASH, anyValue);
    expect((await ledger.tasks(taskId)).status).to.equal(Status.InProgress);
  });

  it('người ngoài nhiệm vụ (kể cả chính Lãnh đạo) bị revert NotMember', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, leader, stranger } = accounts;
    const { taskId } = await createDefaultTask(accounts);
    // Lãnh đạo không nằm trong members: Lãnh đạo không "báo không làm được" với chính mình.
    await expect(ledger.connect(leader).reportCannotDo(taskId, REASON_HASH)).to.be.revertedWithCustomError(
      ledger,
      'NotMember',
    );
    await expect(ledger.connect(stranger).reportCannotDo(taskId, REASON_HASH)).to.be.revertedWithCustomError(
      ledger,
      'NotMember',
    );
  });

  it('đã nộp (Submitted) thì không báo được nữa: revert BadStatus', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, otherStaff } = accounts;
    const { taskId } = await createDefaultTask(accounts);
    await moveTaskTo(accounts, taskId, Status.Submitted);
    await expect(
      ledger.connect(otherStaff).reportCannotDo(taskId, REASON_HASH),
    ).to.be.revertedWithCustomError(ledger, 'BadStatus');
  });
});

describe('TaskLedger: T5 yêu cầu làm lại', () => {
  it('Lãnh đạo trả bài: về InProgress, reworkCount tăng, phát Rework kèm reasonHash', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, leader } = accounts;
    const { taskId } = await createDefaultTask(accounts);
    await moveTaskTo(accounts, taskId, Status.Submitted);

    await expect(ledger.connect(leader).requestRework(taskId, REASON_HASH))
      .to.emit(ledger, 'TaskEvent')
      .withArgs(taskId, Action.Rework, leader.address, REASON_HASH, anyValue);

    const reworkedTask = await ledger.tasks(taskId);
    expect(reworkedTask.status).to.equal(Status.InProgress);
    expect(reworkedTask.reworkCount).to.equal(1n);
    // Hash bài bị trả lại vẫn giữ, chưa bị xóa.
    expect(reworkedTask.lastSubmissionHash).to.equal(SUBMISSION_HASH);
  });

  it('vòng Nộp -> Làm lại -> Nộp lặp được nhiều lần, rồi hoàn thành', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, leader, submitter } = accounts;
    const { taskId } = await createDefaultTask(accounts);
    await moveTaskTo(accounts, taskId, Status.Submitted);

    await ledger.connect(leader).requestRework(taskId, REASON_HASH);
    await ledger.connect(submitter).submit(taskId, SECOND_SUBMISSION_HASH);
    expect((await ledger.tasks(taskId)).lastSubmissionHash).to.equal(SECOND_SUBMISSION_HASH);

    await ledger.connect(leader).requestRework(taskId, REASON_HASH);
    expect((await ledger.tasks(taskId)).reworkCount).to.equal(2n);

    await ledger.connect(submitter).submit(taskId, SUBMISSION_HASH);
    await ledger.connect(leader).complete(taskId, CHAT_DIGEST);
    expect((await ledger.tasks(taskId)).status).to.equal(Status.Completed);
  });

  it('người nộp, hoặc Lãnh đạo khác, yêu cầu làm lại bị revert NotLeader', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, submitter, stranger } = accounts;
    const { taskId } = await createDefaultTask(accounts);
    await moveTaskTo(accounts, taskId, Status.Submitted);
    // stranger được đăng ký Lãnh đạo cấp cao nhất, nhưng không phải Lãnh đạo của nhiệm vụ này.
    await ledger.setMember(stranger.address, Role.Leader, 3);

    await expect(ledger.connect(submitter).requestRework(taskId, REASON_HASH)).to.be.revertedWithCustomError(
      ledger,
      'NotLeader',
    );
    await expect(ledger.connect(stranger).requestRework(taskId, REASON_HASH)).to.be.revertedWithCustomError(
      ledger,
      'NotLeader',
    );
  });

  it('chưa nộp thì không yêu cầu làm lại được: revert BadStatus', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, leader } = accounts;
    const { taskId } = await createDefaultTask(accounts);
    await moveTaskTo(accounts, taskId, Status.InProgress);
    await expect(ledger.connect(leader).requestRework(taskId, REASON_HASH)).to.be.revertedWithCustomError(
      ledger,
      'BadStatus',
    );
  });
});

describe('TaskLedger: T7 hủy nhiệm vụ', () => {
  // Hủy được ở cả 3 trạng thái còn mở: viết một test cho mỗi trạng thái bằng vòng lặp.
  for (const [statusName, startStatus] of [
    ['Assigned', Status.Assigned],
    ['InProgress', Status.InProgress],
    ['Submitted', Status.Submitted],
  ]) {
    it(`Lãnh đạo hủy được khi ${statusName}: về Cancelled, phát Cancel kèm chatDigest`, async () => {
      const accounts = await loadFixture(deployWithMembersFixture);
      const { ledger, leader } = accounts;
      const { taskId } = await createDefaultTask(accounts);
      await moveTaskTo(accounts, taskId, startStatus);

      await expect(ledger.connect(leader).cancel(taskId, CHAT_DIGEST))
        .to.emit(ledger, 'TaskEvent')
        .withArgs(taskId, Action.Cancel, leader.address, CHAT_DIGEST, anyValue);
      expect((await ledger.tasks(taskId)).status).to.equal(Status.Cancelled);
    });
  }

  it('Lãnh đạo khác hoặc thành viên hủy bị revert NotLeader', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, submitter, stranger } = accounts;
    const { taskId } = await createDefaultTask(accounts);
    await ledger.setMember(stranger.address, Role.Leader, 3);

    await expect(ledger.connect(stranger).cancel(taskId, CHAT_DIGEST)).to.be.revertedWithCustomError(
      ledger,
      'NotLeader',
    );
    await expect(ledger.connect(submitter).cancel(taskId, CHAT_DIGEST)).to.be.revertedWithCustomError(
      ledger,
      'NotLeader',
    );
  });
});

describe('Nghiệm thu 1: mỗi chuyển trạng thái T1 đến T7 phát đúng MỘT TaskEvent', () => {
  // Đếm log trong receipt: phát thừa một sự kiện thì server (M04) sẽ áp dụng một hành động hai
  // lần; thiếu thì database không bao giờ biết hành động đã xảy ra (M03-R05).
  async function countTaskEvents(ledger, transactionPromise) {
    const receipt = await (await transactionPromise).wait();
    return receipt.logs.filter(log => ledger.interface.parseLog(log)?.name === 'TaskEvent').length;
  }

  it('T1, T2, T3, T4, T5, T4, T6 và T7 mỗi giao dịch đúng 1 sự kiện', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, leader, submitter, otherStaff } = accounts;
    const deadline = (await time.latest()) + ONE_DAY_SECONDS;
    const members = [submitter.address, otherStaff.address];

    const createTransaction = ledger
      .connect(leader)
      .createTask(FORM_HASH, 1, members, submitter.address, deadline);
    expect(await countTaskEvents(ledger, createTransaction)).to.equal(1);
    const taskId = 1n;

    expect(await countTaskEvents(ledger, ledger.connect(submitter).accept(taskId))).to.equal(1);
    expect(
      await countTaskEvents(ledger, ledger.connect(otherStaff).reportCannotDo(taskId, REASON_HASH)),
    ).to.equal(1);
    expect(await countTaskEvents(ledger, ledger.connect(submitter).submit(taskId, SUBMISSION_HASH))).to.equal(
      1,
    );
    expect(await countTaskEvents(ledger, ledger.connect(leader).requestRework(taskId, REASON_HASH))).to.equal(
      1,
    );
    expect(await countTaskEvents(ledger, ledger.connect(submitter).submit(taskId, SUBMISSION_HASH))).to.equal(
      1,
    );
    expect(await countTaskEvents(ledger, ledger.connect(leader).complete(taskId, CHAT_DIGEST))).to.equal(1);

    // T7 trên một nhiệm vụ thứ hai.
    await ledger.connect(leader).createTask(FORM_HASH, 1, members, submitter.address, deadline);
    expect(await countTaskEvents(ledger, ledger.connect(leader).cancel(2n, CHAT_DIGEST))).to.equal(1);
  });
});

// Fixture có sẵn một nhiệm vụ Assigned. Tách riêng để loadFixture chụp luôn bước tạo nhiệm vụ,
// các test bên dưới khỏi phải tạo lại.
async function deployWithTaskFixture() {
  const accounts = await deployWithMembersFixture();
  const { taskId } = await createDefaultTask(accounts);
  return { ...accounts, taskId };
}

describe('M03-R06: ví bị thu hồi không gọi được hàm nào', () => {
  it('thu hồi bằng role None: clearance về 0 dù truyền số khác, phát MemberSet(None, 0)', async () => {
    const { ledger, submitter } = await loadFixture(deployWithTaskFixture);
    await expect(ledger.setMember(submitter.address, Role.None, 3))
      .to.emit(ledger, 'MemberSet')
      .withArgs(submitter.address, Role.None, 0);
    expect(await ledger.roleOf(submitter.address)).to.equal(Role.None);
    expect(await ledger.clearanceOf(submitter.address)).to.equal(0n);
  });

  it('Lãnh đạo bị thu hồi: không tạo, không làm lại, không hoàn thành, không hủy được nhiệm vụ của mình', async () => {
    const accounts = await loadFixture(deployWithTaskFixture);
    const { ledger, leader, submitter, taskId } = accounts;
    await ledger.connect(submitter).accept(taskId);
    await ledger.connect(submitter).submit(taskId, SUBMISSION_HASH);
    await ledger.setMember(leader.address, Role.None, 0);

    const deadline = (await time.latest()) + ONE_DAY_SECONDS;
    await expect(
      ledger.connect(leader).createTask(FORM_HASH, 1, [submitter.address], submitter.address, deadline),
    ).to.be.revertedWithCustomError(ledger, 'NotLeader');
    await expect(ledger.connect(leader).requestRework(taskId, REASON_HASH)).to.be.revertedWithCustomError(
      ledger,
      'NotLeader',
    );
    await expect(ledger.connect(leader).complete(taskId, CHAT_DIGEST)).to.be.revertedWithCustomError(
      ledger,
      'NotLeader',
    );
    await expect(ledger.connect(leader).cancel(taskId, CHAT_DIGEST)).to.be.revertedWithCustomError(
      ledger,
      'NotLeader',
    );
  });

  it('Người nộp bị thu hồi: không nhận, không nộp được', async () => {
    const { ledger, submitter, taskId } = await loadFixture(deployWithTaskFixture);
    await ledger.setMember(submitter.address, Role.None, 0);
    await expect(ledger.connect(submitter).accept(taskId)).to.be.revertedWithCustomError(
      ledger,
      'NotSubmitter',
    );

    // Đăng ký lại rồi nhận, rồi thu hồi lần nữa: bước nộp cũng bị chặn.
    await ledger.setMember(submitter.address, Role.Staff, 3);
    await ledger.connect(submitter).accept(taskId);
    await ledger.setMember(submitter.address, Role.None, 0);
    await expect(ledger.connect(submitter).submit(taskId, SUBMISSION_HASH)).to.be.revertedWithCustomError(
      ledger,
      'NotSubmitter',
    );
  });

  it('thành viên bị thu hồi không báo "không làm được"', async () => {
    const { ledger, otherStaff, taskId } = await loadFixture(deployWithTaskFixture);
    await ledger.setMember(otherStaff.address, Role.None, 0);
    await expect(
      ledger.connect(otherStaff).reportCannotDo(taskId, REASON_HASH),
    ).to.be.revertedWithCustomError(ledger, 'NotMember');
  });

  it('Nhân viên đổi sang vai trò Lãnh đạo thì mất quyền của thành viên trong nhiệm vụ cũ', async () => {
    const { ledger, submitter, taskId } = await loadFixture(deployWithTaskFixture);
    await ledger.setMember(submitter.address, Role.Leader, 3);
    await expect(ledger.connect(submitter).accept(taskId)).to.be.revertedWithCustomError(
      ledger,
      'NotSubmitter',
    );
    await expect(ledger.connect(submitter).reportCannotDo(taskId, REASON_HASH)).to.be.revertedWithCustomError(
      ledger,
      'NotMember',
    );
  });

  it('bị hạ cấp mật xuống dưới mức nhiệm vụ thì bị revert ClearanceTooLow', async () => {
    const accounts = await loadFixture(deployWithMembersFixture);
    const { ledger, leader, submitter } = accounts;
    // Nhiệm vụ Tuyệt mật (3), chỉ có submitter (cấp 3) làm thành viên.
    const deadline = (await time.latest()) + ONE_DAY_SECONDS;
    await ledger.connect(leader).createTask(FORM_HASH, 3, [submitter.address], submitter.address, deadline);
    const taskId = 1n;

    await ledger.setMember(submitter.address, Role.Staff, 2);
    await expect(ledger.connect(submitter).accept(taskId)).to.be.revertedWithCustomError(
      ledger,
      'ClearanceTooLow',
    );
    await expect(ledger.connect(submitter).reportCannotDo(taskId, REASON_HASH)).to.be.revertedWithCustomError(
      ledger,
      'ClearanceTooLow',
    );

    await ledger.setMember(leader.address, Role.Leader, 2);
    await expect(ledger.connect(leader).cancel(taskId, CHAT_DIGEST)).to.be.revertedWithCustomError(
      ledger,
      'ClearanceTooLow',
    );
  });
});

describe('Nghiệm thu 3: không gọi được hàm nào sau Completed hoặc Cancelled', () => {
  // Mọi hàm đều gọi bằng ĐÚNG người có quyền, để chắc lỗi trả về là do trạng thái kết thúc
  // (BadStatus) chứ không phải do sai người gọi.
  async function expectEveryActionBlocked({ ledger, leader, submitter, otherStaff, taskId }) {
    const blockedCalls = {
      accept: ledger.connect(submitter).accept(taskId),
      reportCannotDo: ledger.connect(otherStaff).reportCannotDo(taskId, REASON_HASH),
      submit: ledger.connect(submitter).submit(taskId, SUBMISSION_HASH),
      requestRework: ledger.connect(leader).requestRework(taskId, REASON_HASH),
      complete: ledger.connect(leader).complete(taskId, CHAT_DIGEST),
      cancel: ledger.connect(leader).cancel(taskId, CHAT_DIGEST),
    };
    for (const [functionName, callPromise] of Object.entries(blockedCalls)) {
      await expect(callPromise, functionName).to.be.revertedWithCustomError(ledger, 'BadStatus');
    }
  }

  it('sau Completed: 6 hàm đều revert BadStatus, trạng thái vẫn Completed', async () => {
    const accounts = await loadFixture(deployWithTaskFixture);
    const { ledger, leader, taskId } = accounts;
    await moveTaskTo(accounts, taskId, Status.Submitted);
    await ledger.connect(leader).complete(taskId, CHAT_DIGEST);

    await expectEveryActionBlocked(accounts);
    expect((await ledger.tasks(taskId)).status).to.equal(Status.Completed);
  });

  it('sau Cancelled: 6 hàm đều revert BadStatus, trạng thái vẫn Cancelled', async () => {
    const accounts = await loadFixture(deployWithTaskFixture);
    const { ledger, leader, taskId } = accounts;
    await ledger.connect(leader).cancel(taskId, CHAT_DIGEST);

    await expectEveryActionBlocked(accounts);
    expect((await ledger.tasks(taskId)).status).to.equal(Status.Cancelled);
  });
});

describe('Nghiệm thu 2: các dòng còn lại của bảng điều kiện revert', () => {
  it('submit: thành viên không phải người nộp bị revert NotSubmitter', async () => {
    const accounts = await loadFixture(deployWithTaskFixture);
    const { ledger, otherStaff, taskId } = accounts;
    await moveTaskTo(accounts, taskId, Status.InProgress);
    await expect(ledger.connect(otherStaff).submit(taskId, SUBMISSION_HASH)).to.be.revertedWithCustomError(
      ledger,
      'NotSubmitter',
    );
  });

  it('complete: Lãnh đạo khác bị revert NotLeader', async () => {
    const accounts = await loadFixture(deployWithTaskFixture);
    const { ledger, stranger, taskId } = accounts;
    await moveTaskTo(accounts, taskId, Status.Submitted);
    await ledger.setMember(stranger.address, Role.Leader, 3);
    await expect(ledger.connect(stranger).complete(taskId, CHAT_DIGEST)).to.be.revertedWithCustomError(
      ledger,
      'NotLeader',
    );
  });

  it('nhiệm vụ không tồn tại (id 0 và id chưa cấp) thì mọi hàm đều bị chặn', async () => {
    const { ledger, leader, submitter, otherStaff } = await loadFixture(deployWithTaskFixture);
    for (const missingTaskId of [0n, 999n]) {
      await expect(ledger.connect(submitter).accept(missingTaskId)).to.be.revertedWithCustomError(
        ledger,
        'NotSubmitter',
      );
      await expect(
        ledger.connect(submitter).submit(missingTaskId, SUBMISSION_HASH),
      ).to.be.revertedWithCustomError(ledger, 'NotSubmitter');
      await expect(
        ledger.connect(otherStaff).reportCannotDo(missingTaskId, REASON_HASH),
      ).to.be.revertedWithCustomError(ledger, 'NotMember');
      await expect(
        ledger.connect(leader).requestRework(missingTaskId, REASON_HASH),
      ).to.be.revertedWithCustomError(ledger, 'NotLeader');
      await expect(ledger.connect(leader).complete(missingTaskId, CHAT_DIGEST)).to.be.revertedWithCustomError(
        ledger,
        'NotLeader',
      );
      await expect(ledger.connect(leader).cancel(missingTaskId, CHAT_DIGEST)).to.be.revertedWithCustomError(
        ledger,
        'NotLeader',
      );
    }
  });
});
