#pragma once
// Browser backend boundary: resource lookup is unchanged in shape; ONNX bytes
// are sent to the independent real inference worker. No prediction is implemented here.
#include <array>
#include <filesystem>
#include <memory>
#include <mutex>
#include <optional>
#include <unordered_map>
#include <vector>
#include "Common/Conf.h"

MAA_RES_NS_BEGIN
struct BrowserTensor { std::vector<int64_t> shape; std::vector<float> data; };
class BrowserClassifierSession
{
public:
    static std::shared_ptr<BrowserClassifierSession> create(const std::filesystem::path& path);
    const std::array<int64_t,4>& input_shape() const { return shape_; }
    std::optional<std::vector<float>> run(const std::vector<float>& input) const;
    std::optional<BrowserTensor> infer(const std::vector<float>& input, const std::array<int64_t,4>& dims) const;
private:
    std::vector<uint8_t> model_;
    std::array<int64_t,4> shape_{};
};
class BrowserNNResMgr
{
public:
    bool lazy_load_classifier(const std::filesystem::path& path);
    std::shared_ptr<BrowserClassifierSession> classifier(const std::string& name);
    bool lazy_load_detector(const std::filesystem::path& path);
    std::shared_ptr<BrowserClassifierSession> detector(const std::string& name);
    bool lazy_load_ocr(const std::filesystem::path& path);
    std::shared_ptr<BrowserClassifierSession> ocr(const std::string& name,const std::string& file);
    std::vector<std::string> ocr_keys(const std::string& name);
    void clear();
private:
    std::vector<std::filesystem::path> classifier_roots_, detector_roots_, ocr_roots_;
    std::unordered_map<std::string,std::shared_ptr<BrowserClassifierSession>> classifiers_;
    std::mutex mutex_;
};
MAA_RES_NS_END
