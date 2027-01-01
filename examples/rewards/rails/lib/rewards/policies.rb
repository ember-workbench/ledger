# frozen_string_literal: true

# The policies of the demo: who can send a command.
module Rewards
  # A user of the demo. A member has the ID of the member; the admin has `admin: true`.
  DemoUser = Data.define(:id, :admin) do
    def initialize(id:, admin: false) = super

    def admin? = admin == true
  end

  # The member of an account ID `<member>+<program>`.
  def self.member_of(account_id) = account_id.to_s.split("+", 2).first.to_s

  def self.admin?(user) = user.respond_to?(:admin?) && user.admin?

  # The policies of the demo commands. Over HTTP, the ID of the account comes from the Scribe
  # context `points_account`.
  module Policies
    # The admin, or the member of the account in the context. The Scribe catalog asks with no
    # context: then any user can see the command. A run always has the context, because the
    # account is a need of the command.
    MEMBER_OR_ADMIN = lambda do |user, context|
      next true if Rewards.admin?(user)
      next false if user.nil?

      account = context["points_account"]
      account.nil? || Rewards.member_of(account) == user.id.to_s
    end

    ADMIN_ONLY = ->(user, _context) { Rewards.admin?(user) }

    # A command that only a process or a clock sends. HTTP cannot send it.
    INTERNAL_ONLY = ->(_user, _context) { false }
  end
end
