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
