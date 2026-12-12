# frozen_string_literal: true

module RewardsDemo
  # The demo routes: the rows of the views, the accounts and the time of the demo.
  class DemoController < ActionController::API
    VIEW_NAMES = Rewards::VIEWS.map { |view| view.view_name.to_s }.freeze

    def view
      name = params[:name].to_s
      id = params[:id].to_s
      return problem(404, "not-found", "No view has this name") unless VIEW_NAMES.include?(name)
      return problem(403, "forbidden", "Not allowed") unless view_allowed?(name, id)

      view_class = Rewards::VIEWS.find { |item| item.view_name.to_s == name }
      render json: { data: view_class.read(id) }
    end

    def accounts
      return problem(403, "forbidden", "Not allowed") unless Rewards.admin?(user)

      render json: { data: Rewards::BalancesView.all }
    end

    def clock = render(json: { data: { now: Rewards.time(Clock.now) } })

    def advance
      return problem(403, "forbidden", "Not allowed") unless Rewards.admin?(user)

      days = JSON.parse(request.raw_post.presence || "{}")["days"]
      unless days.is_a?(Integer) && days.between?(0, 3650)
        return problem(400, "bad-request", "days is a whole number from 0 to 3650")
      end

      sent = RewardsDemo.advance(days)
      render json: { data: { now: Rewards.time(Clock.now), sent: sent } }
    rescue JSON::ParserError
      problem(400, "bad-request", "The body is not JSON")
    end

    private

    def user = RewardsDemo.user(request)

    def view_allowed?(name, id)
      return true if Rewards.admin?(user)

      !user.nil? && name != "rewards_liability" && Rewards.member_of(id) == user.id
    end

    def problem(status, code, title)
      render status: status, json: { errors: [{ status: status.to_s, code: code, title: title }] }
    end
  end
end
